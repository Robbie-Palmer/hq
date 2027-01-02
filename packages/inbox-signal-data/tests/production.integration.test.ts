import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { expect, it } from "vitest";
import worker from "../scripts/production/worker";
import { endpoint } from "../scripts/private/protocol";

it("runs the disabled content Worker and verifies synthetic key rotation in workerd", async () => {
  const result = await build({
    entryPoints: ["scripts/production/worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["workerd"],
    external: ["node:*", "cloudflare:sockets"],
  });
  const script = result.outputFiles[0]?.text;
  if (!script) throw new Error("worker build");
  const env = {
    version: 1,
    status: "active",
    activatedAt: new Date().toISOString(),
    key: randomBytes(32).toString("base64"),
  };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: "2026-08-01",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      cf: false,
      r2Buckets: ["ARCHIVE"],
      bindings: { INBOX_SIGNAL_KEK_V1: JSON.stringify(env) },
    }),
  );
  try {
    expect(
      (await mf.dispatchFetch("https://example.invalid/", { method: "POST", body: "synthetic" }))
        .status,
    ).toBe(403);
    const denied = await mf.dispatchFetch(endpoint, { method: "POST", body: "synthetic" });
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(await denied.text()).toBe("");
    const service = await mf.getWorker();
    await service.scheduled({ cron: "* * * * *" });
    const bucket = await mf.getR2Bucket("ARCHIVE");
    const { objects } = await bucket.list();
    expect(objects.map((o) => o.key.split("/")[1]).sort()).toEqual(["receipts", "telemetry"]);
    for (const { key } of objects) {
      const data = await (await bucket.get(key))?.text();
      expect(data).not.toContain(env.key);
      if (key.startsWith("operations/receipts/"))
        expect(JSON.parse(data ?? "{}")).toMatchObject({
          synthetic: "passed",
          privateIngestionAllowed: false,
        });
    }
  } finally {
    await mf.dispose();
  }
}, 30000);

it.each(["revoked", "expired", "malformed"])(
  "refuses a %s key before accessing storage",
  async (problem) => {
    const key = {
      version: 1,
      status: problem === "revoked" ? "revoked" : "active",
      key: randomBytes(32).toString("base64"),
      activatedAt: problem === "expired" ? "2020-01-01" : new Date().toISOString(),
    };
    let accessed = false;
    await expect(
      worker.scheduled(
        {},
        {
          INBOX_SIGNAL_KEK_V1: problem === "malformed" ? "bad" : JSON.stringify(key),
          ARCHIVE: {
            async get() {
              accessed = true;
              return null;
            },
            async put() {
              accessed = true;
            },
            async delete() {
              accessed = true;
            },
            async list() {
              accessed = true;
              return { objects: [], truncated: false };
            },
          },
        },
      ),
    ).rejects.toThrow("Content canary failed");
    expect(accessed).toBe(false);
  },
);

it("does not emit a success receipt after an unverifiable purge", async () => {
  const stored = new Map<string, ArrayBuffer | string>();
  const secret = JSON.stringify({
    version: 1,
    status: "active",
    activatedAt: new Date().toISOString(),
    key: randomBytes(32).toString("base64"),
  });
  await expect(
    worker.scheduled(
      {},
      {
        INBOX_SIGNAL_KEK_V1: secret,
        ARCHIVE: {
          async get(key) {
            const value = stored.get(key);
            return value instanceof ArrayBuffer
              ? {
                  async arrayBuffer() {
                    return value;
                  },
                }
              : null;
          },
          async put(key, bytes) {
            stored.set(key, bytes);
          },
          async delete() {},
          async list() {
            return { objects: [...stored.keys()].map((key) => ({ key })), truncated: false };
          },
        },
      },
    ),
  ).rejects.toThrow("Content canary failed");
  expect(stored.size).toBe(1);
  expect([...stored.keys()].every((key) => key.startsWith("inbox-signal/v1/temporary_work/"))).toBe(
    true,
  );
});

it("keeps public ingress, preview URLs, schedules and automatic request logging off", () => {
  const config = JSON.parse(readFileSync("scripts/production/wrangler.jsonc", "utf8"));
  expect(config).toMatchObject({
    name: "inbox-signal-content",
    workers_dev: false,
    preview_urls: false,
    observability: {
      enabled: false,
      logs: { enabled: false, invocation_logs: false },
      traces: { enabled: false },
    },
  });
  for (const option of ["route", "routes", "triggers", "tail_consumers", "vars", "services"])
    expect(config).not.toHaveProperty(option);
  expect(config.r2_buckets).toEqual([
    { binding: "ARCHIVE", bucket_name: "inbox-signal-production" },
  ]);
});
