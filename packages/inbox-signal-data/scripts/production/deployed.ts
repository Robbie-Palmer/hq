import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { InventoryCheck } from "../rehearsal/lifecycle";
import type { Message } from "../rehearsal/catalogue";
import { check, RehearsalError } from "../rehearsal/stores";
import { dopplerEnv, dopplerPath } from "./doppler";
import { issue } from "./issue";
import { objects } from "./inventory";
import { digest, command, namespace, prefix, manifestSchema, type Plan } from "./owner-grant";

function runTrigger(action: "install" | "remove", slot: number) {
  execFileSync(
    dopplerPath(),
    [
      "run",
      "--no-fallback",
      "--project",
      "personal-site",
      "--config",
      "ops_inbox_signal_deploy",
      "--only-secrets",
      "CLOUDFLARE_API_TOKEN",
      "--",
      process.execPath,
      "scripts/production/trigger.ts",
      action,
      String(slot),
    ],
    {
      env: dopplerEnv,
      stdio: "pipe",
      timeout: 85000,
    },
  );
}
function trigger(action: "install" | "remove", slot: number) {
  try {
    runTrigger(action, slot);
  } catch {
    // A provider can acknowledge a schedule change after the request has
    // timed out. Removal rechecks the exact slot and accepts an empty list.
    if (action === "remove") {
      try {
        return runTrigger(action, slot);
      } catch {
        throw new RehearsalError("trigger cleanup");
      }
    }
    throw new RehearsalError("trigger installation");
  }
}
function describe(m: Message) {
  return {
    id: m.id,
    objects: m.objects.map((o) => ({ id: o.metadata.objectId, digest: o.digest })),
  };
}

export async function deployed({ operation, retained, target }: Parameters<InventoryCheck>[0]) {
  const manifest = manifestSchema.parse({
    operation,
    account: target.account,
    thread: target.thread,
    retained: describe(retained),
    target: describe(target),
  });
  check(
    retained.thread === target.thread && retained.account === target.account,
    "inventory scope",
  );
  const root = `${prefix}${operation}/`;
  const receipt = `operations/receipts/${operation}`;
  const telemetry = `operations/telemetry/${operation}`;
  const inventory = objects(manifest);
  const account = process.env.REHEARSAL_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  check(account && /^[a-f0-9]{32}$/.test(account) && token, "control identity");
  const base =
    "https://api.cloudflare.com/client/v4/accounts/" +
    account +
    "/r2/buckets/inbox-signal-production/objects";
  async function api(path: string, method = "GET", body?: string) {
    const response = await fetch(base + path, {
      method,
      body,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 404 && method === "GET" && path.startsWith("/")) return null;
    check(response.ok, "control channel");
    return response.text();
  }
  const get = (key: string) => api(`/${encodeURIComponent(key)}`);
  async function listing() {
    const page = JSON.parse(
      (await api(`?prefix=${encodeURIComponent(prefix)}&limit=100`)) ?? "null",
    );
    check(
      page?.success &&
        Array.isArray(page.result) &&
        !page.result_info?.cursor &&
        !page.result_info?.is_truncated,
      "control listing",
    );
    return page.result.map((entry: { key: string }) => entry.key) as string[];
  }
  check(
    !(await listing()).length && (await get(receipt)) === null && (await get(telemetry)) === null,
    "control collision",
  );
  async function verifyEvidence(phase: Plan["phase"], evidence: string, slot: number) {
    if (phase === "prepare") {
      check(evidence === digest(JSON.stringify(manifest)), "checkpoint digest");
      const compareKeys = (a: string, b: string) => a.localeCompare(b, "en");
      const keys = (await listing()).sort(compareKeys);
      const first = inventory.find((i) => i.purge);
      const expected = [
        command,
        `${root}prepared`,
        `${root}claim`,
        ...inventory.map((i) => root + i.path),
        ...inventory.filter((i) => i !== first).map((i) => root + i.key),
      ].sort(compareKeys);
      check(
        isDeepStrictEqual(keys, expected) && first && (await get(root + first.key)) === null,
        "checkpoint inventory",
      );
    } else {
      const value = JSON.parse(evidence);
      const start = Date.parse(value.started),
        end = Date.parse(value.completed);
      check(
        start >= slot * 1000 &&
          end >= start &&
          end <= Date.now() + 5000 &&
          isDeepStrictEqual(value, {
            operation,
            started: new Date(start).toISOString(),
            completed: new Date(end).toISOString(),
            synthetic: "passed",
            envelope: 1,
            privateIngestionAllowed: false,
          }) &&
          isDeepStrictEqual(JSON.parse((await get(telemetry)) ?? "null"), {
            canaryPassed: 1,
          }),
        "deployment receipt",
      );
    }
  }
  async function waitForEvidence(phase: Plan["phase"], slot: number) {
    await wait(Math.max(0, slot * 1000 - Date.now()));
    while (Date.now() < (slot + 130) * 1000) {
      const evidence = await get(phase === "prepare" ? `${root}prepared` : receipt);
      if (evidence !== null) {
        await verifyEvidence(phase, evidence, slot);
        console.error(`Verified synthetic ${phase}`);
        return;
      }
      const failure = await get(`${prefix}failure`);
      check(failure !== "authorization", "scheduled authorization");
      check(failure === null, "scheduled inventory");
      await wait(5000);
    }
    check(false, "scheduled verification timed out");
  }
  async function step(phase: Plan["phase"], slot: number) {
    // Allow propagation without keeping a live signature in storage for the wait.
    await wait(Math.max(0, (slot - 180) * 1000 - Date.now()));
    const issued = Math.floor(Date.now() / 1000);
    check(issued < slot - 30, "missed signing window");
    const raw = await issue({ phase, manifest, audience: namespace, slot, issued }).catch(() => {
      throw new RehearsalError("owner verification");
    });
    const path = `/${encodeURIComponent(command)}`;
    check((await get(command)) === null, "concurrent verification");
    try {
      const result = JSON.parse((await api(path, "PUT", raw)) ?? "null");
      check(result.success && (await get(command)) === raw, "command readback");
      console.error(`Staged synthetic ${phase}`);
      await waitForEvidence(phase, slot);
    } finally {
      if ((await get(command)) === raw) {
        const failureKey = `${prefix}failure`;
        const failure = await get(failureKey);
        if (failure === "authorization" || failure === "inventory") {
          await api(`/${encodeURIComponent(failureKey)}`, "DELETE");
        }
        await api(path, "DELETE");
        check((await get(command)) === null, "command cleanup");
      }
    }
  }
  return async () => {
    const first = Math.ceil(Date.now() / 60000 + 16) * 60;
    try {
      trigger("install", first);
      console.error("Paired synthetic schedule verified");
      await step("prepare", first);
      await step("reconcile", first + 240);
      check(!(await listing()).length, "remaining temporary inventory");
    } finally {
      trigger("remove", first);
    }
  };
}
