import { objects, runInventory, type Storage } from "../scripts/production/inventory";
import { fixtureMarker } from "../scripts/rehearsal/fixture";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { expect, it } from "vitest";
import {
  command,
  digest,
  namespace,
  prefix,
  verifyCommand,
  type Plan,
} from "../scripts/production/owner-grant";
import { message, type Message } from "../scripts/rehearsal/catalogue";
import { generateWrappingKey } from "../scripts/rehearsal/envelope";

it("pins the issuer, rejects an altered batch, and resumes a partial archive purge in a fresh workerd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "owner-test-"));
  const key = join(dir, "synthetic");
  let mf: Miniflare | undefined;
  try {
    execFileSync("ssh-keygen", ["-q", "-N", "", "-t", "ed25519", "-f", key], { stdio: "pipe" });
    const pin = digest(
      Buffer.from(readFileSync(`${key}.pub`, "utf8").split(" ")[1] ?? "", "base64"),
    );
    const bundle = await build({
      entryPoints: ["scripts/production/worker.ts"],
      write: false,
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["workerd"],
      external: ["node:*", "cloudflare:sockets"],
      plugins: [
        {
          name: "temporary-owner",
          setup(build) {
            build.onLoad({ filter: /owner-pin\.ts$/ }, () => ({
              contents: `export const signingPin = ${JSON.stringify(pin)}`,
            }));
          },
        },
      ],
    });
    const script = bundle.outputFiles[0]?.text ?? "";
    if (!script) throw Error("Missing test bundle");
    const kek = JSON.stringify({
      version: 1,
      status: "active",
      activatedAt: new Date().toISOString(),
      key: randomBytes(32).toString("base64"),
    });
    function start() {
      return new Miniflare(
        convertV4MiniflareOptions({
          modules: true,
          script,
          compatibilityDate: "2026-08-01",
          compatibilityFlags: ["nodejs_compat"],
          host: "127.0.0.1",
          cf: false,
          r2Buckets: ["ARCHIVE"],
          resourcePersistencePath: dir,
          bindings: { INBOX_SIGNAL_KEK_V1: kek },
        }),
      );
    }
    const account = crypto.randomUUID(),
      thread = crypto.randomUUID(),
      operation = crypto.randomUUID();
    const marker = fixtureMarker(operation);
    const original = await generateWrappingKey();
    const describeMessage = (m: Message) => ({
      id: m.id,
      objects: m.objects.map((o) => ({ id: o.metadata.objectId, digest: o.digest })),
    });
    const retained = describeMessage(await message(account, thread, marker, original, false));
    const target = describeMessage(await message(account, thread, marker, original, true));
    const slot = Math.floor(Date.now() / 60000) * 60;
    const plan: Plan = {
      audience: namespace,
      issued: slot,
      slot,
      phase: "prepare",
      manifest: { operation, account, thread, retained, target },
    };
    const sign = (plan: Plan) => {
      const proof = execFileSync("ssh-keygen", ["-Y", "sign", "-f", key, "-n", namespace], {
        stdio: "pipe",
        input: JSON.stringify(plan),
        encoding: "utf8",
      })
        .trim()
        .split("\n")
        .slice(1, -1)
        .join("");
      return JSON.stringify({ plan, proof });
    };
    const incomplete = structuredClone(plan);
    incomplete.manifest.target.objects.pop();
    await expect(verifyCommand(sign(incomplete), pin, slot, slot)).rejects.toThrow();
    const divergent = structuredClone(plan);
    divergent.manifest.thread = crypto.randomUUID();
    expect(() => objects(divergent.manifest)).toThrow();
    const stale = { ...plan, issued: slot - 600 };
    await expect(verifyCommand(sign(stale), pin, slot, slot)).rejects.toThrow();
    const raw = sign(plan);
    expect(raw.includes(marker)).toBe(false);
    await verifyCommand(raw, pin, slot, slot);
    for (const [payload, anchor, scheduled, now] of [
      [raw.replace("prepare", "reconcile"), pin, slot, slot],
      [raw, digest("another owner"), slot, slot],
      [raw, pin, slot + 60, slot + 60],
      [raw, pin, slot, slot + 120],
      [raw.replace(operation, crypto.randomUUID()), pin, slot, slot],
      [raw.replace('"phase"', '"extra":true,"phase"'), pin, slot, slot],
    ] as const)
      await expect(verifyCommand(payload, anchor, scheduled, now)).rejects.toThrow();
    mf = start();
    const bucket = await mf.getR2Bucket("ARCHIVE");
    const outside = "inbox-signal/v1/raw_mime/test-outside";
    await bucket.put(outside, "unrelated");
    // Exercise both phases directly too, including replay of a claim.
    // The subsequent workerd run independently verifies the signed command.
    const store = bucket as unknown as Storage;
    const wrappingKey = await generateWrappingKey();
    await runInventory(store, wrappingKey, plan);
    await expect(runInventory(store, wrappingKey, plan)).rejects.toThrow();
    await runInventory(store, wrappingKey, { ...plan, phase: "reconcile" });
    expect(await bucket.get(outside)).not.toBeNull();
    await bucket.put(command, raw);
    const invoke = async (runtime: Miniflare) =>
      (await runtime.getWorker()).scheduled({
        scheduledTime: new Date(slot * 1000),
        cron: "* * * * *",
      });
    await invoke(mf);
    const root = `${prefix + operation}/`;
    expect((await bucket.get(`${root}prepared`)) !== null).toBe(true);
    expect((await bucket.list({ prefix: `${root}inbox-signal/` })).objects).toHaveLength(7);
    expect((await bucket.list({ prefix: "operations/" })).objects).toHaveLength(0);
    for (const { key } of (await bucket.list()).objects) {
      const stored = await bucket.get(key);
      if (!stored) throw Error("Missing fixture");
      expect(Buffer.from(await stored.arrayBuffer()).includes(marker)).toBe(false);
    }
    await mf.dispose();
    mf = start();
    const next = await mf.getR2Bucket("ARCHIVE");
    await next.put(command, sign({ ...plan, phase: "reconcile" }));
    await invoke(mf);
    expect((await next.list({ prefix: root })).objects).toHaveLength(0);
    expect(await (await next.get(outside))?.text()).toBe("unrelated");
    expect(await (await next.get(`operations/receipts/${operation}`))?.json()).toMatchObject({
      operation,
      synthetic: "passed",
      privateIngestionAllowed: false,
    });
  } finally {
    await mf?.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
