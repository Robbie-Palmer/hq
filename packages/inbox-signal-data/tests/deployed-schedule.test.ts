import { afterEach, expect, it, vi } from "vitest";
import { deployed } from "../scripts/production/deployed";
import { command, prefix, type Plan } from "../scripts/production/owner-grant";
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

it.each(["timeout", "partial", "denied"])(
  "cleans up the command and schedule without signing reconciliation on %s",
  async (failure) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("REHEARSAL_ACCOUNT_ID", "0".repeat(32));
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "synthetic");
    const records = new Map<string, string>();
    vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
      const url = new URL(input);
      if (url.searchParams.has("prefix"))
        return Response.json({
          success: true,
          result: [...records.keys()].map((key) => ({ key })),
        });
      const key = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      if (options.method === "PUT") {
        expect(key).toBe(command);
        records.set(key, String(options.body));
        if (failure === "denied") records.set(`${prefix}failure`, "authorization");
        if (failure === "partial")
          records.set(`${prefix + operation}/prepared`, "wrong fingerprint");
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
    await expect(verify()).rejects.toThrow(
      {
        timeout: "scheduled verification timed out",
        partial: "checkpoint digest",
        denied: "scheduled authorization",
      }[failure],
    );
    expect(calls.issue).toHaveBeenCalledOnce();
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
