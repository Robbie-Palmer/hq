import { Buffer } from "node:buffer";
import { importJWK, jwtVerify } from "jose";
import {
  encryptedContentClasses,
  encryptedObjectKey,
  purgeAndVerifyEncryptedObject,
  type EncryptedObjectBucket,
} from "../../src/object-storage";
import { parameters, unwrap } from "./envelope";
import {
  checkpoint,
  due,
  grantSchema,
  requireCondition,
  transition,
  verifyCommit,
  type Checkpoint,
  type Grant,
  type Live,
} from "./content-policy";

type Stored = { etag: string; arrayBuffer(): Promise<ArrayBuffer> };
export type Bucket = Omit<EncryptedObjectBucket, "get"> & {
  get(key: string): Promise<Stored | null>;
  put(key: string, value: string, options: { onlyIf: { etagMatches: string } }): Promise<unknown>;
};
export type Bindings = {
  SYNTHETIC_ARCHIVE: Bucket;
  JOURNAL: Bucket;
  SAMPLE_COPIES?: { fetch(request: Request): Promise<Response> };
  OWNER_PUBLIC_JWK: string;
  OWNER_ID: string;
  ACCOUNT_ID: string;
  FIXTURE_KEK: string | CryptoKey;
};

const root = "object-journal/";
export function journalKey(id: Parameters<typeof encryptedObjectKey>[0]) {
  return root + encryptedObjectKey(id);
}

async function authorize(request: Request, env: Bindings, now: number) {
  requireCondition(
    request.method === "POST" && request.url === "https://content.invalid/v1/content",
  );
  if (request.body) requireCondition((await request.body.getReader().read()).done);
  const bearer = request.headers.get("Authorization");
  requireCondition(
    typeof bearer === "string" && bearer.startsWith("Bearer ") && bearer.length <= 4096,
  );
  const jwk = JSON.parse(env.OWNER_PUBLIC_JWK);
  requireCondition(jwk.kty === "EC" && jwk.crv === "P-256" && !jwk.d);
  const { payload } = await jwtVerify(bearer.slice(7), await importJWK(jwk, "ES256"), {
    algorithms: ["ES256"],
    typ: "inbox-owner+jwt",
    currentDate: new Date(now * 1000),
    issuer: "inbox-signal-owner",
    subject: env.OWNER_ID,
    audience: "inbox-signal-rehearsal",
  });
  const grant = grantSchema.parse(payload);
  requireCondition(
    grant.accountId === env.ACCOUNT_ID &&
      grant.iat <= now &&
      grant.exp > now &&
      grant.exp - grant.iat <= 60,
  );
  return grant;
}

async function load(env: Bindings, path: string, now: number) {
  const value = await env.JOURNAL.get(path);
  requireCondition(value);
  const item = checkpoint.parse(JSON.parse(new TextDecoder().decode(await value.arrayBuffer())));
  if (item.state !== "absent") {
    requireCondition(
      journalKey(item.metadata) === path &&
        item.owner === env.OWNER_ID &&
        item.metadata.keyVersion ===
          (typeof env.FIXTURE_KEK === "string" ? "fixture-v1" : "content-v1") &&
        item.metadata.accountId === env.ACCOUNT_ID &&
        item.createdAt <= item.writtenAt &&
        item.writtenAt <= now,
    );
  }
  return { item, etag: value.etag };
}

async function save(env: Bindings, path: string, etag: string, item: Checkpoint) {
  requireCondition(
    await env.JOURNAL.put(path, JSON.stringify(checkpoint.parse(item)), {
      onlyIf: { etagMatches: etag },
    }),
  );
}

async function fixtureKey(value: string) {
  const raw = Buffer.from(value, "base64");
  requireCondition(raw.length === 32);
  return crypto.subtle
    .importKey("raw", raw, "AES-KW", false, ["unwrapKey"])
    .finally(() => raw.fill(0));
}

async function read(env: Bindings, item: Live, grant: Grant, etag: string, clock: () => number) {
  requireCondition(item.state === "retained");
  const object = await env.SYNTHETIC_ARCHIVE.get(encryptedObjectKey(item.metadata));
  requireCondition(object);
  const kek =
    typeof env.FIXTURE_KEK === "string" ? await fixtureKey(env.FIXTURE_KEK) : env.FIXTURE_KEK;
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      parameters(item.metadata),
      await unwrap(item.metadata, kek),
      await object.arrayBuffer(),
    ),
  );
  try {
    const current = await env.JOURNAL.get(journalKey(grant));
    const now = clock();
    requireCondition(current?.etag === etag && grant.exp > now && !due(item, now));
    return new Response(plaintext, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } finally {
    plaintext.fill(0);
  }
}

async function handle(request: Request, env: Bindings, clock: () => number) {
  const grant = await authorize(request, env, clock());
  return executeAuthorized(env, grant, clock);
}

// Only called after verifying a JWT or inside the closed, signed synthetic plan.
export async function executeAuthorized(env: Bindings, grant: Grant, clock: () => number) {
  requireCondition(
    grant.sub === env.OWNER_ID &&
      grant.accountId === env.ACCOUNT_ID &&
      grant.iat <= clock() &&
      grant.exp - grant.iat <= 60,
  );
  const path = journalKey(grant);
  const { item, etag } = await load(env, path, clock());
  const now = clock();
  requireCondition(
    item.state !== "absent" &&
      item.revision === grant.revision &&
      now < grant.exp &&
      !due(item, now),
  );
  if (grant.action === "read") return read(env, item, grant, etag, clock);
  const next = transition(item, grant, now);
  await save(env, path, etag, next);
  return new Response(null, {
    status: next.state === "committed" ? 202 : 204,
    headers: { "Cache-Control": "no-store" },
  });
}

function restoredIdentity(path: string, accountId: string) {
  const segments = path.split("/");
  const contentClass = encryptedContentClasses.find((c) => c === segments[3]);
  const objectId = segments[7];
  const objectVersion = Number(segments[8]?.split(".")[0]);
  requireCondition(objectId && contentClass);
  const id = { accountId, contentClass, objectId, objectVersion };
  requireCondition(journalKey(id) === path);
  return id;
}

async function reconcileCopies(
  env: Bindings,
  identity: Parameters<typeof encryptedObjectKey>[0],
  operation: string,
) {
  if (identity.contentClass === "evaluation_sample") {
    // Explicit verifier only. No network fallback. A retry uses the
    // original operation even if a previous attempt removed some copies.
    requireCondition(env.SAMPLE_COPIES);
    const result = await env.SAMPLE_COPIES.fetch(
      new Request("https://copies.invalid/purge", {
        method: "POST",
        body: JSON.stringify({ operation, key: encryptedObjectKey(identity) }),
      }),
    );
    requireCondition(result.status === 204);
  }
}

async function recover(env: Bindings, path: string, now: number) {
  const { item, etag } = await load(env, path, now);
  if (item.state === "absent") {
    // A restore must not resurrect an already deleted version. The journal
    // lives outside the restored archive and only records immutable paths.
    const id = restoredIdentity(path, env.ACCOUNT_ID);
    const key = encryptedObjectKey(id);
    if (await env.SYNTHETIC_ARCHIVE.get(key)) {
      await purgeAndVerifyEncryptedObject(env.SYNTHETIC_ARCHIVE, key);
    }
    await reconcileCopies(env, id, item.operation);
    return;
  }
  if (item.state === "retained" || item.state === "pending") {
    if (!due(item, now)) return;
    requireCondition(item.state !== "retained" || !item.hold);
    const { owner, createdAt, writtenAt, metadata, revision } = item;
    await save(env, path, etag, {
      owner,
      createdAt,
      writtenAt,
      metadata,
      revision: revision + 1,
      state: "expired",
      operation: crypto.randomUUID(),
    });
    return recover(env, path, now);
  }
  if (item.state === "committed") verifyCommit(item, now);
  else requireCondition(due(item, now));
  // A confirmed version is immutable. A crash on either side of DELETE
  // leaves the same checkpoint for a later invocation to verify and finish.
  await purgeAndVerifyEncryptedObject(env.SYNTHETIC_ARCHIVE, encryptedObjectKey(item.metadata));
  const operation = item.state === "committed" ? item.request.operation : item.operation;
  await reconcileCopies(env, item.metadata, operation);
  await save(env, path, etag, {
    state: "absent",
    operation,
    completedAt: now,
  });
}

async function recoverAll(env: Bindings, clock: () => number) {
  let cursor: string | undefined;
  let failed = false;
  do {
    const page = await env.JOURNAL.list({ prefix: root, cursor });
    for (const { key } of page.objects) {
      try {
        await recover(env, key, clock());
      } catch {
        failed = true;
      }
    }
    if (page.truncated) requireCondition(page.cursor && page.cursor !== cursor);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  requireCondition(!failed);
}

export function contentService(clock = () => Math.floor(Date.now() / 1000)) {
  return {
    async fetch(request: Request, env: Bindings) {
      try {
        return await handle(request, env, clock);
      } catch {
        return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
      }
    },
    async scheduled(_event: unknown, env: Bindings) {
      try {
        await recoverAll(env, clock);
      } catch {
        throw new Error("Object recovery incomplete");
      }
    },
  };
}

export default contentService();
