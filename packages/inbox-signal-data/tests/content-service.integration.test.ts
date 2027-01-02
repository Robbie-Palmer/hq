import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { build } from "esbuild";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  Miniflare,
  convertV4MiniflareOptions,
  Response as LocalResponse,
  type V4FetchHandler,
} from "miniflare";
import { expect, it } from "vitest";
import { day, type Grant } from "../scripts/rehearsal/content-policy";
import { journalKey } from "../scripts/rehearsal/content-worker";
import { encrypt } from "../scripts/rehearsal/envelope";
import { local, migrate } from "../scripts/rehearsal/stores";
import { seed, verifyEnvelope } from "../scripts/rehearsal/catalogue";
import { sampleStore } from "../scripts/rehearsal/dvc";
import { exercise } from "./imap-fixture";

const start = 1800000000;

async function setup(
  kind: "raw_mime" | "temporary_work" | "evaluation_sample" = "raw_mime",
  copies?: V4FetchHandler,
) {
  const owner = crypto.randomUUID();
  const account = crypto.randomUUID();
  const keys = await generateKeyPair("ES256");
  const raw = randomBytes(32);
  const kek = await crypto.subtle.importKey("raw", raw, "AES-KW", false, ["wrapKey"]);
  const input = await exercise("ok");
  if (!input.exact || !input.bytes || input.unsafe) throw Error("IMAP verification failed");
  const source = Buffer.from(input.bytes);
  const item = await encrypt(account, kind, source, kek);
  const path = journalKey(item.metadata);
  const record = {
    owner,
    metadata: item.metadata,
    state: "retained",
    revision: 1,
    createdAt: start,
    writtenAt: start,
  };
  const { objectId, objectVersion, contentClass } = item.metadata;
  const bindings = {
    OWNER_ID: owner,
    ACCOUNT_ID: account,
    OWNER_PUBLIC_JWK: JSON.stringify(await exportJWK(keys.publicKey)),
    FIXTURE_KEK: raw.toString("base64"),
  };
  raw.fill(0);
  // Test time belongs to the harness. Neither the URL nor grant supplies it.
  const bundle = await build({
    entryPoints: ["tests/workerd-harness.ts"],
    write: false,
    bundle: true,
    format: "esm",
    platform: "browser",
    external: ["node:*"],
  });
  const script = bundle.outputFiles[0]?.text ?? "";
  if (!script) throw Error("Missing script");
  const root = mkdtempSync(join(tmpdir(), "signal-workerd-"));
  let now = start;
  let mf: Miniflare;
  async function restart(time = now, loseAck = false) {
    if (mf) await mf.dispose();
    now = time;
    mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script,
        compatibilityDate: "2026-08-01",
        compatibilityFlags: ["nodejs_compat"],
        host: "127.0.0.1",
        cf: false,
        r2Buckets: ["SYNTHETIC_ARCHIVE", "JOURNAL"],
        serviceBindings: copies ? { SAMPLE_COPIES: copies } : {},
        resourcePersistencePath: root,
        logRequests: false,
        bindings: { ...bindings, CLOCK: time, LOSE_ACK: loseAck },
      }),
    );
    await mf.ready;
  }
  const journal = () => mf.getR2Bucket("JOURNAL");
  const archive = () => mf.getR2Bucket("SYNTHETIC_ARCHIVE");
  async function cleanup() {
    try {
      await mf?.dispose();
    } finally {
      source.fill(0);
      rmSync(root, { force: true, recursive: true });
    }
  }
  try {
    await restart();
    await (await journal()).put(path, JSON.stringify(record));
    await (await archive()).put(item.key, item.bytes);
  } catch (error) {
    await cleanup();
    throw error;
  }
  async function sign(
    action: Grant["action"],
    revision: number,
    extra: Record<string, unknown> = {},
    key = keys.privateKey,
  ) {
    return new SignJWT({
      iss: "inbox-signal-owner",
      sub: owner,
      aud: "inbox-signal-rehearsal",
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + 60,
      accountId: account,
      objectId,
      objectVersion,
      contentClass,
      revision,
      action,
      ...extra,
    })
      .setProtectedHeader({ alg: "ES256", typ: "inbox-owner+jwt" })
      .sign(key);
  }
  async function send(token: string, body?: string) {
    const response = await mf.dispatchFetch("https://content.invalid/v1/content", {
      method: "POST",
      body,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    if (response.status === 200) expect(bytes.equals(source)).toBe(true);
    else expect(bytes.length).toBe(0);
    bytes.fill(0);
    return response.status;
  }
  async function run(
    action: Grant["action"],
    revision: number,
    extra: Record<string, unknown> = {},
  ) {
    return send(await sign(action, revision, extra));
  }
  async function state() {
    const stored = await (await journal()).get(path);
    if (!stored) throw Error("Missing checkpoint");
    return JSON.parse(await stored.text());
  }
  return {
    sign,
    send,
    run,
    restart,
    cleanup,
    state,
    archive,
    journal,
    path,
    item: {
      ...item,
      digest: createHash("sha256").update(source).digest("hex"),
      length: source.length,
    },
    sweep: async () => (await mf.getWorker()).scheduled({ cron: "* * * * *" }),
  };
}

it("authenticates owner, account, version and lifetime and revokes outstanding reads", async () => {
  const f = await setup();
  try {
    expect(await f.send("")).toBe(403);
    const attacker = await generateKeyPair("ES256");
    expect(await f.send(await f.sign("read", 1, {}, attacker.privateKey))).toBe(403);
    for (const extra of [
      { aud: "other" },
      { sub: crypto.randomUUID() },
      { accountId: crypto.randomUUID() },
      { objectId: crypto.randomUUID() },
      { objectVersion: 2 },
      { iat: start + 1 },
      { exp: start },
      { exp: start + 61 },
      { action: "delete" },
      { key: "unknown" },
    ]) {
      expect(await f.run("read", 1, extra)).toBe(403);
    }
    const grant = await f.sign("read", 1);
    expect(await f.send(grant, "unexpected input")).toBe(403);
    expect(await f.send(grant)).toBe(200);
    expect(await f.run("revoke", 1)).toBe(204);
    expect(await f.send(grant)).toBe(403);
    expect(await f.run("read", 2)).toBe(200);
    await (await f.archive()).put(f.item.key, "corrupt");
    expect(await f.run("read", 2)).toBe(403);
  } finally {
    await f.cleanup();
  }
}, 30000);

it("keeps an owner hold until release, permits undo and rejects racing or stale decisions", async () => {
  const f = await setup();
  try {
    const deadline = start + 30 * day;
    expect(await f.run("request", 1, { deadline: deadline - 1 })).toBe(403);
    const operation = crypto.randomUUID();
    const request = await f.sign("request", 1, { deadline, jti: operation });
    expect((await Promise.all([f.send(request), f.send(request)])).sort()).toEqual([204, 403]);
    expect(await f.run("read", 2)).toBe(403);
    expect(await f.run("confirm", 2, { deadline, operation })).toBe(403);
    expect(await f.run("restore", 2, { operation })).toBe(204);
    expect(await f.run("read", 3)).toBe(200);
    expect(await f.run("hold", 3, { reason: "legal" })).toBe(204);
    expect((await f.state()).hold.reviewBy).toBe(start + 365 * day);
    await f.restart(start + 366 * day);
    expect(await f.run("request", 4, { deadline: start + 396 * day })).toBe(403);
    expect(await f.run("release", 4)).toBe(204);
    expect(await f.run("confirm", 5, { deadline, operation })).toBe(403);
    expect(await f.run("request", 5, { deadline: start + 396 * day })).toBe(204);
    expect(await f.run("hold", 6, { reason: "dispute" })).toBe(204);
    expect((await f.state()).request === undefined).toBe(true);
  } finally {
    await f.cleanup();
  }
}, 30000);

it.each([false, true])(
  "recovers committed deletion in a fresh process with lost delete acknowledgement %s",
  async (lost) => {
    const f = await setup();
    try {
      const operation = crypto.randomUUID();
      const deadline = start + 30 * day;
      expect(await f.run("request", 1, { deadline, jti: operation })).toBe(204);
      await f.restart(deadline);
      await f.sweep();
      expect((await f.state()).state).toBe("pending");
      expect(await f.run("confirm", 2, { deadline, operation, jti: operation })).toBe(403);
      expect(
        await f.run("confirm", 2, { deadline, operation, iat: deadline - 1, exp: deadline + 5 }),
      ).toBe(403);
      expect(await f.run("confirm", 2, { deadline, operation: crypto.randomUUID() })).toBe(403);
      expect(await f.run("confirm", 2, { deadline, operation })).toBe(202);
      expect(await f.run("restore", 3, { operation })).toBe(403);
      expect((await f.state()).state).toBe("committed");
      if (lost) {
        await f.restart(deadline, true);
        await f.sweep();
        expect((await f.state()).state).toBe("committed");
        expect((await (await f.archive()).get(f.item.key)) === null).toBe(true);
      }
      await f.restart();
      await f.sweep();
      const final = await f.state();
      expect(final.state).toBe("absent");
      expect(final.operation === operation).toBe(true);
      expect(Object.keys(final).sort()).toEqual(["completedAt", "operation", "state"]);
      expect((await (await f.archive()).get(f.item.key)) === null).toBe(true);
      expect((await (await f.archive()).list()).objects.length).toBe(0);
      // Simulate a restored copy without rolling back the independent journal.
      await (await f.archive()).put(f.item.key, f.item.bytes);
      await f.restart();
      expect(await f.run("read", 1)).toBe(403);
      await f.sweep();
      expect((await (await f.archive()).get(f.item.key)) === null).toBe(true);
      expect((await f.state()).operation === operation).toBe(true);
      expect(await f.run("read", 1)).toBe(403);
    } finally {
      await f.cleanup();
    }
  },
  30000,
);

it("explicitly expires temporary ciphertext across restarts", async () => {
  const f = await setup("temporary_work");
  try {
    await f.restart(start + day - 1);
    await f.sweep();
    expect(await f.run("read", 1)).toBe(200);
    await f.restart(start + day);
    expect(await f.run("read", 1)).toBe(403);
    await f.sweep();
    expect((await f.state()).state).toBe("absent");
    expect((await (await f.archive()).get(f.item.key)) === null).toBe(true);
  } finally {
    await f.cleanup();
  }
}, 30000);

it("requires a new decision when a later raw write delays deletion beyond recovery", async () => {
  const f = await setup();
  try {
    const operation = crypto.randomUUID();
    const deadline = start + 30 * day;
    expect(await f.run("request", 1, { deadline, jti: operation })).toBe(204);
    const pending = await f.state();
    await (await f.journal()).put(
      f.path,
      JSON.stringify({ ...pending, writtenAt: deadline - day }),
    );
    await f.restart(deadline);
    expect(await f.run("confirm", 2, { deadline, operation })).toBe(403);
    await f.sweep();
    expect((await f.state()).state).toBe("pending");
    expect(Boolean(await (await f.archive()).get(f.item.key))).toBe(true);
    expect(await f.run("restore", 2, { operation })).toBe(204);
  } finally {
    await f.cleanup();
  }
}, 30000);

const copyStatus = (attempt: number) => (attempt === 2 ? 503 : 204);

// The explicit workstation task exercises DVC itself. Ordinary CI needs
// neither the DVC executable nor any network or deployment credential.
it.runIf(process.env.INBOX_SIGNAL_LOCAL_DVC === "1")(
  "retries an interrupted sample purge across workerd, PGlite and both DVC caches",
  async () => {
    await local(async ({ db, checkpoint }) => {
      const operation = crypto.randomUUID();
      let expectedKey = "";
      let attempt = 0;
      let catalogue = db;
      const f = await setup("evaluation_sample", async (request) => {
        try {
          const body = (await request.json()) as { key: string; operation: string };
          if (
            !expectedKey ||
            request.method !== "POST" ||
            body.key !== expectedKey ||
            body.operation !== operation
          )
            return new LocalResponse(null, { status: 403 });
          // This disposable catalogue holds exactly one sample, seeded below.
          // The query uses the generated identity, never the request body.
          const id = f.item.metadata.objectId;
          await catalogue.exec(`BEGIN;
            DELETE FROM content_object WHERE id='${id}' AND object_key='${expectedKey}';
            DELETE FROM content_hash WHERE id='${id}';
            COMMIT;`);
          const rows = await catalogue.rows(`SELECT id FROM content_object WHERE id='${id}'
            UNION ALL SELECT id FROM content_hash WHERE id='${id}'`);
          if (rows.length) throw new Error("catalogue");
          attempt++;
          if (attempt === 1) return new LocalResponse(null, { status: 503 });
          await sample.purge();
          // Also lose a successful DVC acknowledgement before checkpointing.
          const status = copyStatus(attempt);
          return new LocalResponse(null, { status });
        } catch {
          return new LocalResponse(null, { status: 503 });
        }
      });
      const sample = sampleStore();
      try {
        const { metadata: m, key, digest, length, bytes } = f.item;
        expectedKey = key;
        await migrate(db);
        await seed(db, m.accountId);
        await db.exec(`INSERT INTO content_hash(id,account_id,digest,byte_length)
          VALUES ('${m.objectId}','${m.accountId}','${digest}',${length});
          INSERT INTO content_object(id,account_id,content_hash_id,content_class,object_key,key_version,nonce_base64,wrapped_data_key_base64)
          VALUES ('${m.objectId}','${m.accountId}','${m.objectId}','evaluation_sample','${key}','${m.keyVersion}','${m.nonceBase64}','${m.wrappedDataKeyBase64}');`);
        await verifyEnvelope(db, f.item, m);
        await sample.stage(new Uint8Array(bytes));
        const restore = await checkpoint();
        const deadline = start + 30 * day;
        expect(await f.run("request", 1, { deadline, jti: operation })).toBe(204);
        await f.restart(deadline);
        expect(await f.run("confirm", 2, { operation, deadline })).toBe(202);
        for (const count of [1, 2]) {
          await f.sweep().catch(() => undefined);
          expect(attempt).toBe(count);
          expect((await f.state()).state).toBe("committed");
          expect(await f.run("read", 3)).toBe(403);
          if (count === 1) {
            catalogue = await restore();
            await verifyEnvelope(catalogue, f.item, m);
          }
          await f.restart();
        }
        await f.sweep();
        expect(attempt).toBe(3);
        expect((await f.state()).state).toBe("absent");
        expect((await f.state()).operation === operation).toBe(true);
        expect((await (await f.archive()).list()).objects.length).toBe(0);
        // Even a database-only restore after completion must reconcile.
        await catalogue.close();
        catalogue = await restore();
        await verifyEnvelope(catalogue, f.item, m);
        await f.restart();
        await f.sweep();
        expect(attempt).toBe(4);
        expect((await catalogue.rows("SELECT 1 FROM content_object")).length).toBe(0);
      } finally {
        await f.cleanup();
        await sample.dispose();
        if (catalogue !== db) await catalogue.close();
      }
    });
  },
  90000,
);
