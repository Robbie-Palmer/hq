import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { build } from "esbuild";
import { exportJWK, generateKeyPair } from "jose";
import {
  Miniflare,
  convertV4MiniflareOptions,
  Response as LocalResponse,
  type V4FetchHandler,
} from "miniflare";
import { expect, it } from "vitest";
import { sync } from "../scripts/private/adapter";
import {
  mailbox,
  policySchema,
  signedRequest,
  now,
  type Command,
} from "../scripts/private/protocol";
import { day } from "../scripts/rehearsal/content-policy";
import harness from "./private-harness";
import type { Storage } from "../scripts/production/inventory";
import { exercise } from "./imap-fixture";

async function signing() {
  const keys = await generateKeyPair("ES256", { extractable: true });
  return { key: await exportJWK(keys.privateKey), pub: await exportJWK(keys.publicKey) };
}

async function setup(runtime: string) {
  const owner = await signing(),
    adapter = await signing(),
    start = now();
  const policy = policySchema.parse({
    owner: crypto.randomUUID(),
    adapter: crypto.randomUUID(),
    account: crypto.randomUUID(),
    mailbox: mailbox("fixture"),
    revision: 1,
    ownerKey: owner.pub,
    adapterKey: adapter.pub,
    uidValidity: 37,
    after: 0,
    uids: [7, 8],
    importUntil: start + 600,
  });
  const bundle = await build({
    entryPoints: ["tests/private-harness.ts"],
    write: false,
    bundle: true,
    format: "esm",
    platform: "browser",
    conditions: ["workerd"],
    external: ["node:*", "cloudflare:sockets"],
  });
  let db = new PGlite();
  for (const file of readdirSync("drizzle")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync(join("drizzle", file), "utf8"));
  await db.query(
    "INSERT INTO mailbox_account (id,provider,provider_account_id) VALUES ($1,'proton_bridge',$2)",
    [policy.account, policy.mailbox],
  );
  await db.query(
    "INSERT INTO provider_sync_state (account_id,resource_kind,cursor) VALUES ($1,'INBOX','37:0')",
    [policy.account],
  );
  await db.exec(readFileSync("scripts/private/role.sql", "utf8"));
  await db.exec("SET ROLE inbox_signal_content");
  await expect(db.exec("DELETE FROM audit_event")).rejects.toThrow();
  await expect(
    db.exec("UPDATE mailbox_account SET provider_state=provider_state"),
  ).rejects.toThrow();
  await db.exec("RESET ROLE");
  const query = async (request: Pick<Request, "json">) => {
    const { sql, values } = (await request.json()) as { sql: string; values: string[] };
    try {
      const result = await db.query(sql, values);
      if (sql === "BEGIN") await db.exec("SET LOCAL ROLE inbox_signal_content");
      return new LocalResponse(JSON.stringify(result.rows));
    } catch (error) {
      console.error("Fixture SQL failure", (error as { code: string }).code, sql.slice(0, 32));
      return new LocalResponse(null, { status: 400 });
    }
  };
  const sql: V4FetchHandler = (request) => query(request);
  const dir = mkdtempSync(join(tmpdir(), "inbox-private-test-"));
  const key = JSON.stringify({
    version: 1,
    status: "active",
    activatedAt: new Date().toISOString(),
    key: randomBytes(32).toString("base64"),
  });
  let mf: Miniflare,
    time = start;
  let fault = "";
  async function restart(fail = "", at = start) {
    fault = fail;
    await mf?.dispose();
    time = at;
    mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: bundle.outputFiles[0]?.text ?? "",
        compatibilityDate: "2026-08-01",
        compatibilityFlags: ["nodejs_compat"],
        host: "127.0.0.1",
        cf: false,
        r2Buckets: ["ARCHIVE"],
        resourcePersistencePath: dir,
        serviceBindings: { SQL: sql },
        bindings: { TIME: time, FAIL: fail, KEY: key, POLICY: JSON.stringify(policy) },
      }),
    );
  }
  async function send(request: Request) {
    // Run the same operations through both runtimes. V8 coverage in the
    // test process cannot observe the separately bundled workerd isolate.
    if (runtime === "node") {
      return harness.fetch(request, {
        TIME: time,
        KEY: key,
        FAIL: fault,
        POLICY: JSON.stringify(policy),
        ARCHIVE: (await mf.getR2Bucket("ARCHIVE")) as unknown as Storage,
        SQL: {
          async fetch(input) {
            const result = await query(input);
            return new Response(await result.text(), { status: result.status });
          },
        },
      });
    }
    const res = await mf.dispatchFetch(request.url, {
      method: "POST",
      body: await request.text(),
      headers: Object.fromEntries(request.headers),
    });
    return new Response(await res.arrayBuffer(), {
      status: res.status,
      headers: Object.fromEntries(res.headers),
    });
  }
  async function call(cmd: Command, signer = owner, issued = time) {
    return send(await signedRequest(policy, signer.key, cmd, issued));
  }
  async function action(cmd: Command, status = 200) {
    const response = await call(cmd);
    expect(response.status, cmd.action).toBe(status);
    return await response.json();
  }
  async function run(problem = "ok") {
    const trace = await exercise(problem, false, async (source) =>
      sync(source, policy, adapter.key, send, () => time),
    );
    expect(trace.unsafe).toBe(false);
    return trace.verbs.filter((v) => v === "UID").length;
  }
  async function snapshot() {
    const data = await db.dumpDataDir();
    return async () => {
      await db.close();
      db = new PGlite({ loadDataDir: data });
    };
  }
  async function close() {
    await mf?.dispose();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return {
    start,
    policy,
    owner,
    adapter,
    run,
    call,
    action,
    send,
    restart,
    close,
    snapshot,
    db: () => db,
    bucket: () => mf.getR2Bucket("ARCHIVE"),
  };
}

type Session = Awaited<ReturnType<typeof setup>>;
async function importBatch(s: Session) {
  await s.restart("write");
  await expect(s.run("writable")).rejects.toThrow();
  await expect(s.run("wrongUid")).rejects.toThrow();
  await expect(s.run()).rejects.toThrow();
  expect((await s.db().query("SELECT cursor FROM provider_sync_state")).rows).toEqual([
    { cursor: "37:0" },
  ]);
  expect((await (await s.bucket()).list({ prefix: "inbox-signal/" })).objects).toHaveLength(1);
  await s.restart("catalogue");
  await expect(s.run()).rejects.toThrow();
  expect((await s.db().query("SELECT id FROM mail_message")).rows).toHaveLength(0);
  expect((await (await s.bucket()).list({ prefix: "inbox-signal/" })).objects).toHaveLength(2);
  await s.restart();
  expect(await s.run()).toBe(2);
  expect(await s.run()).toBe(0);
  const input = await exercise("ok");
  if (!input.bytes) throw Error();
  const retry = { action: "import", uid: 8, source: input.bytes.toString("base64") } as const;
  expect((await s.call(retry, s.adapter)).status).toBe(200);
  const changed = Buffer.concat([input.bytes, Buffer.from("changed")]).toString("base64");
  expect((await s.call({ ...retry, source: changed }, s.adapter)).status).toBe(403);
  expect((await s.call({ ...retry, uid: 9 }, s.adapter)).status).toBe(403);
  expect((await s.db().query("SELECT id FROM mail_message")).rows).toHaveLength(2);
  expect((await s.db().query("SELECT id FROM content_hash")).rows).toHaveLength(2);
  const bucket = await s.bucket();
  const objects = await bucket.list({ prefix: "inbox-signal/" });
  expect(objects.objects).toHaveLength(4);
  for (const { key } of objects.objects) {
    const stored = await bucket.get(key);
    if (!stored) throw Error();
    expect(Buffer.from(await stored.arrayBuffer()).includes(input.bytes)).toBe(false);
  }
  return input.bytes;
}

async function controls(s: Session, raw: Buffer) {
  const uid = 7;
  const inspect = { action: "inspect", uid } as const;
  expect((await s.call(inspect, s.adapter)).status).toBe(403);
  expect((await s.call(inspect, s.owner, s.start - 60)).status).toBe(403);
  const item = await s.action(inspect);
  const read = { action: "read", uid, revision: 1, object: item.objects[0] } as const;
  expect(Buffer.from(await (await s.call(read)).arrayBuffer()).equals(raw)).toBe(true);
  expect(
    Buffer.from(await (await s.call({ ...read, object: item.objects[1] })).arrayBuffer()),
  ).toEqual(Buffer.from([0, 255, 0]));
  await s.action({ action: "revoke", uid, revision: 1 });
  expect((await s.call(read)).status).toBe(403);
  const request = { action: "request", uid, revision: 3, manifest: item.manifest } as const;
  await s.action({ action: "hold", uid, revision: 2, reason: "tax" });
  expect((await s.call(request)).status).toBe(403);
  await s.action({ action: "release", uid, revision: 3 });
  const first = await s.action({ ...request, revision: 4 });
  expect((await s.call({ ...read, revision: 5 })).status).toBe(403);
  await s.action({ action: "restore", uid, revision: 5, operation: first.request.operation });
  expect((await s.call({ ...read, revision: 6 })).status).toBe(200);
  const pending = await s.action({ ...request, revision: 6 });
  const { deadline, operation } = pending.request;
  expect(deadline).toBe(s.start + 30 * day);
  const confirm = {
    action: "confirm",
    uid,
    revision: 7,
    deadline,
    operation,
    manifest: item.manifest,
  } as const;
  expect((await s.call(confirm)).status).toBe(403);
  await s.restart("purge", deadline);
  expect((await s.call({ ...confirm, operation: first.request.operation })).status).toBe(403);
  await s.action(confirm, 202);
  return { deadline, operation, uid };
}

it.each(["workerd", "node"])(
  "%s resumes a signed read-only batch and reconciles a confirmed purge after a crash and SQL restore",
  async (runtime) => {
    const s = await setup(runtime);
    try {
      const input = await importBatch(s);
      const restore = await s.snapshot();
      await s
        .db()
        .exec(
          "DELETE FROM provider_sync_state; UPDATE mailbox_account SET provider_state='mailbox_purged', provider_account_id=id::text",
        );
      expect((await s.call({ action: "cursor" }, s.adapter)).status).toBe(403);
      const { deadline, operation, uid } = await controls(s, input);
      const recover = { action: "recover", operation, uid } as const;
      expect((await s.call(recover)).status).toBe(403);
      expect(
        (await (await s.bucket()).list({ prefix: "operations/receipts/" })).objects,
      ).toHaveLength(0);
      await s.restart("", deadline + 1);
      await s.action(recover);
      await restore();
      expect((await s.action({ action: "inspect", uid })).state).toBe("absent");
      await s.action(recover);
      for (const table of ["mail_message", "mail_attachment", "content_object", "content_hash"]) {
        expect((await s.db().query(`SELECT id FROM ${table}`)).rows).toHaveLength(
          table.startsWith("mail_") ? 1 : 2,
        );
      }
      const bucket = await s.bucket();
      for (const prefix of ["inbox-signal/", "proton-envelopes/"])
        expect((await bucket.list({ prefix })).objects).toHaveLength(2);
      expect((await bucket.list({ prefix: "operations/receipts/" })).objects).toHaveLength(1);
      const receipt = await bucket.get(`operations/receipts/${operation}`);
      expect(await receipt?.json()).toEqual({
        operation,
        requested: new Date(s.start * 1000).toISOString(),
        completed: new Date((deadline + 1) * 1000).toISOString(),
        classes: { raw_mime: 1, attachment: 1 },
        provider: "unchanged",
        failedStores: [],
      });
      expect(
        (await s.db().query("SELECT 1 FROM audit_event WHERE event_type='failed'")).rows.length,
      ).toBeGreaterThan(0);
      expect((await s.call({ action: "cursor" }, s.adapter)).status).toBe(403);
    } finally {
      await s.close();
    }
  },
  60000,
);
