import { afterEach, expect, it, vi } from "vitest";
import { deployed } from "../scripts/production/deployed";
import { objects } from "../scripts/production/inventory";
import { command, digest, prefix, type Plan } from "../scripts/production/owner-grant";
import { message } from "../scripts/rehearsal/catalogue";
import { generateWrappingKey } from "../scripts/rehearsal/envelope";
import { fixtureMarker } from "../scripts/rehearsal/fixture";

const calls = vi.hoisted(() => ({
  trigger: vi.fn(),
  issue: vi.fn(async (plan: Plan) => JSON.stringify(plan)),
}));
vi.mock("node:child_process", () => ({ execFileSync: calls.trigger }));
vi.mock("../scripts/production/issue", () => ({ issue: calls.issue }));
vi.mock("node:timers/promises", () => ({
  setTimeout: async (duration: number) => vi.setSystemTime(Date.now() + duration),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function stageEvidence(
  scenario: string,
  { manifest, phase, slot }: Plan,
  records: Map<string, string>,
) {
  const { operation } = manifest;
  const root = `${prefix}${operation}/`;
  const prepared = `${root}prepared`;
  if (phase === "reconcile") {
    records.delete(prepared);
    const time = new Date(slot * 1000).toISOString();
    records.set(
      `operations/receipts/${operation}`,
      JSON.stringify({
        operation,
        started: time,
        completed: time,
        synthetic: "passed",
        envelope: 1,
        privateIngestionAllowed: false,
      }),
    );
    records.set(`operations/telemetry/${operation}`, JSON.stringify({ canaryPassed: 1 }));
    return [];
  }
  if (scenario === "denied") records.set(`${prefix}failure`, "authorization");
  if (scenario === "partial") records.set(prepared, "wrong fingerprint");
  if (scenario !== "duplicate" && scenario !== "shuffled") return [];
  records.set(prepared, digest(JSON.stringify(manifest)));
  const items = objects(manifest);
  const missing = items.find((item) => item.purge);
  return [
    ...items.filter((item) => item !== missing).map((item) => root + item.key),
    ...items.map((item) => root + item.path),
    scenario === "duplicate" ? command : `${root}claim`,
  ].reverse();
}

it.each(["timeout", "partial", "denied", "duplicate", "shuffled"])(
  "checks the inventory and cleans up the command and schedule on %s",
  async (scenario) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("INBOX_SIGNAL_DOPPLER", "/fixture/bin/doppler");
    vi.stubEnv("PATH", "/untrusted");
    vi.stubEnv("REHEARSAL_ACCOUNT_ID", "0".repeat(32));
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "synthetic");
    const records = new Map<string, string>();
    let inventory: string[] = [];
    vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
      const url = new URL(input);
      if (url.searchParams.has("prefix"))
        return Response.json({
          success: true,
          result: [
            ...inventory,
            ...[...records.keys()].filter((key) => key.startsWith(prefix)),
          ].map((key) => ({ key })),
        });
      const key = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      if (options.method === "PUT") {
        expect(key).toBe(command);
        records.set(key, String(options.body));
        inventory = stageEvidence(scenario, JSON.parse(String(options.body)), records);
        return Response.json({ success: true });
      }
      if (options.method === "DELETE") {
        records.delete(key);
        return Response.json({ success: true });
      }
      return records.has(key)
        ? new Response(records.get(key))
        : new Response(null, { status: 404 });
    });
    const operation = crypto.randomUUID(),
      account = crypto.randomUUID(),
      thread = crypto.randomUUID();
    const kek = await generateWrappingKey();
    const retained = await message(account, thread, fixtureMarker(operation), kek, false);
    const target = await message(account, thread, fixtureMarker(operation), kek, true);
    const verify = await deployed({ operation, retained, target });
    const before = Date.now();
    if (scenario === "shuffled") {
      await expect(verify()).resolves.toBeUndefined();
    } else {
      await expect(verify()).rejects.toThrow(
        {
          duplicate: "checkpoint inventory",
          timeout: "scheduled verification timed out",
          partial: "checkpoint digest",
          denied: "scheduled authorization",
        }[scenario],
      );
    }
    expect(calls.issue).toHaveBeenCalledTimes(scenario === "shuffled" ? 2 : 1);
    for (const [program, args, options] of calls.trigger.mock.calls) {
      expect(program).toBe("/fixture/bin/doppler");
      expect(args.at(-4)).toBe(process.execPath);
      expect(options.env).toEqual({ HOME: process.env.HOME, PATH: "/usr/bin:/bin" });
    }
    const plan = calls.issue.mock.calls[0]?.[0];
    if (!plan) throw Error("missing plan");
    expect(plan.phase).toBe("prepare");
    expect(plan.slot * 1000 - before).toBeGreaterThanOrEqual(16 * 60000);
    expect(plan.slot - plan.issued).toBe(180);
    expect(records.has(command)).toBe(false);
    expect(records.has(`${prefix}failure`)).toBe(false);
    expect(calls.trigger.mock.calls.map(([, args]) => args.slice(-2))).toEqual([
      ["install", String(plan.slot)],
      ["remove", String(plan.slot)],
    ]);
  },
);
