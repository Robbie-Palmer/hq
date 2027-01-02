import { Buffer } from "node:buffer";
import {
  encryptedContentClasses,
  encryptedObjectKey,
  purgeAndVerifyEncryptedObject,
} from "../../src/object-storage";
import { checkpoint, day, requireCondition, type Grant } from "../rehearsal/content-policy";
import {
  contentService,
  executeAuthorized,
  journalKey,
  type Bindings,
  type Bucket,
} from "../rehearsal/content-worker";
import { encrypt, generateWrappingKey, rewrap } from "../rehearsal/envelope";
import { fixtureBytes, fixtureMarker } from "../rehearsal/fixture";
import { digest, prefix, type Manifest, type Plan } from "./owner-grant";

export type Storage = Omit<Bucket, "put"> & {
  put(
    key: string,
    bytes: ArrayBuffer | string,
    options?: { onlyIf: { etagMatches: string } | { etagDoesNotMatch: string } },
  ): Promise<unknown>;
};

export function objects(manifest: Manifest) {
  return [manifest.retained, manifest.target].flatMap((m, index) =>
    m.objects.map((object, i) => {
      const contentClass = encryptedContentClasses[i];
      requireCondition(contentClass);
      const identity = {
        accountId: manifest.account,
        objectId: object.id,
        contentClass,
        objectVersion: 1,
      };
      const bytes = fixtureBytes(
        contentClass,
        m.id,
        manifest.thread,
        fixtureMarker(manifest.operation),
        index === 1,
      );
      requireCondition(digest(bytes) === object.digest);
      return {
        identity,
        bytes,
        purge: index === 1,
        key: encryptedObjectKey(identity),
        path: journalKey(identity),
      };
    }),
  );
}

// No ambient archive access. Even a corrupt journal cannot escape this run.
function scoped(storage: Storage, root: string): Bucket {
  return {
    get: (key) => storage.get(root + key),
    delete: (key) => storage.delete(root + key),
    put: (key, data, options) => storage.put(root + key, data, options),
    async list({ prefix, cursor }) {
      const result = await storage.list({ prefix: root + prefix, cursor });
      return {
        ...result,
        objects: result.objects.map(({ key }) => {
          requireCondition(key.startsWith(root + prefix));
          return { key: key.slice(root.length) };
        }),
      };
    },
  };
}
const create = { onlyIf: { etagDoesNotMatch: "*" } };

export async function runInventory(storage: Storage, kek: CryptoKey, plan: Plan) {
  const { manifest, phase } = plan;
  const { operation, account } = manifest;
  const root = `${prefix + operation}/`;
  const handoff = `${root}prepared`;
  const items = objects(manifest);
  const store = scoped(storage, root);
  const fingerprint = digest(JSON.stringify(manifest));
  const prepare = phase === "prepare";
  if (prepare) {
    requireCondition(!(await storage.get(`operations/receipts/${operation}`)));
    requireCondition(await storage.put(`${root}claim`, fingerprint, create));
  } else {
    const proof = await storage.get(handoff);
    requireCondition(proof && Buffer.from(await proof.arrayBuffer()).toString() === fingerprint);
  }
  // The operation is an ephemeral subject for this signed batch only. The
  // verifier checks the real owner key before entering either phase.
  const env: Bindings = {
    SYNTHETIC_ARCHIVE: store,
    JOURNAL: store,
    OWNER_ID: operation,
    ACCOUNT_ID: account,
    OWNER_PUBLIC_JWK: "",
    FIXTURE_KEK: kek,
  };
  // No caller-controlled clock. Advance only for the disposable copies.
  const start = plan.slot;
  const deadline = start + 30 * day;
  const canceled = crypto.randomUUID();
  const run = async (
    item: (typeof items)[number],
    action: Grant["action"],
    revision: number,
    now = start,
  ) => {
    const grant: Grant = {
      ...item.identity,
      action,
      revision,
      iat: now,
      exp: now + 60,
      sub: operation,
      jti: action === "request" ? (revision === 2 ? canceled : operation) : crypto.randomUUID(),
      aud: "inbox-signal-rehearsal",
      iss: "inbox-signal-owner",
      operation: action === "restore" ? canceled : operation,
      deadline,
    };
    return executeAuthorized(env, grant, () => now);
  };
  async function read(item: (typeof items)[number], revision: number) {
    const response = await run(item, "read", revision);
    requireCondition(
      response.status === 200 &&
        response.headers.get("Cache-Control") === "no-store" &&
        Buffer.from(await response.arrayBuffer()).equals(item.bytes),
    );
  }
  async function denied(item: (typeof items)[number], revision: number) {
    let failed = false;
    try {
      await run(item, "read", revision);
    } catch (error) {
      failed = error instanceof Error && error.message === "Content operation denied";
    }
    requireCondition(failed);
  }
  async function prepareArchive() {
    const initial = await generateWrappingKey();
    for (const item of items) {
      const { objectId, contentClass } = item.identity;
      const encrypted = await encrypt(account, contentClass, item.bytes, initial, objectId);
      requireCondition(!Buffer.from(encrypted.bytes).includes(fixtureMarker(operation)));
      requireCondition(await storage.put(root + item.key, encrypted.bytes, create));
      const record = checkpoint.parse({
        metadata: { ...(await rewrap(encrypted.metadata, initial, kek)), keyVersion: "content-v1" },
        state: "retained",
        createdAt: start,
        writtenAt: start,
        revision: 1,
        owner: operation,
      });
      requireCondition(await storage.put(root + item.path, JSON.stringify(record), create));
      await read(item, 1);
      await run(item, "revoke", 1);
      await denied(item, 1);
      await read(item, 2);
      if (!item.purge) continue;
      await run(item, "request", 2);
      await denied(item, 3);
      await run(item, "restore", 3);
      await read(item, 4);
      await run(item, "request", 4);
      if (!["export_bundle", "temporary_work"].includes(contentClass)) {
        requireCondition((await run(item, "confirm", 5, deadline)).status === 202);
      }
    }
    // Interrupt after DELETE and before acknowledgment. Leave the committed
    // journal and all other ciphertext to a separately authorized invocation.
    const first = items.find((item) => item.purge);
    requireCondition(first);
    await store.delete(first.key);
    requireCondition(!(await store.get(first.key)));
    requireCondition(await storage.put(handoff, fingerprint, create));
  }
  if (prepare) return prepareArchive();

  // A second signed command attests that the workstation verified the exact
  // sample, both caches, remote GC, catalogue purge and isolated Neon restore.
  let sampleVerified = false;
  env.SAMPLE_COPIES = {
    async fetch(request) {
      const payload = (await request.json()) as { operation: string; key: string };
      const sample = items.find((item) => item.identity.contentClass === "evaluation_sample");
      requireCondition(payload.operation === operation && payload.key === sample?.key);
      sampleVerified = true;
      return new Response(null, { status: 204 });
    },
  };
  const recover = () => contentService(() => deadline).scheduled({}, env);
  await recover();
  requireCondition(sampleVerified);
  for (const item of items) {
    if (!item.purge) {
      await read(item, 2);
      continue;
    }
    const record = await store.get(item.path);
    requireCondition(record);
    const state = checkpoint.parse(JSON.parse(Buffer.from(await record.arrayBuffer()).toString()));
    requireCondition(state.state === "absent" && !(await store.get(item.key)));
    await denied(item, 6);
  }
  // Restore a deleted ciphertext, then require the independent tombstone to win.
  const first = items.find((item) => item.purge);
  requireCondition(first);
  const restored = await encrypt(
    account,
    first.identity.contentClass,
    first.bytes,
    kek,
    first.identity.objectId,
  );
  requireCondition(await storage.put(root + first.key, restored.bytes, create));
  await denied(first, 6);
  await recover();
  requireCondition(!(await store.get(first.key)));
  for (const item of items) {
    if (!item.purge) await purgeAndVerifyEncryptedObject(store, item.key);
    await store.delete(item.path);
  }
  await storage.delete(handoff);
  await storage.delete(`${root}claim`);
  const remaining = await storage.list({ prefix: root });
  requireCondition(!remaining.truncated && !remaining.objects.length);
}
