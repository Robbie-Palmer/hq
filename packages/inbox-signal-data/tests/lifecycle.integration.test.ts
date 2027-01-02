import { afterEach, expect, it, vi } from "vitest";
import { rehearse } from "../scripts/rehearsal/lifecycle";
import { cloud, local } from "../scripts/rehearsal/stores";

// Regular CI is offline and does not require the DVC executable.
// Both explicit mise rehearsal tasks use the real isolated DVC remote.
const dvc = vi.hoisted(() => ({ stage: vi.fn(), purge: vi.fn(), dispose: vi.fn() }));
vi.mock("../scripts/rehearsal/dvc", () => ({ sampleStore: () => dvc }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("reconciles the pre-purge snapshot and cleans up the retained control", async () => {
  await local(async (env) => {
    expect(await rehearse(env)).toMatch(/^\d+_/);
    expect((await env.bucket.list({ prefix: "" })).objects).toEqual([]);
  });
  expect(dvc.stage).toHaveBeenCalledOnce();
  expect(dvc.purge).toHaveBeenCalledOnce();
  expect(dvc.dispose).toHaveBeenCalledOnce();
}, 30000);

it("withholds the inventory for signing when a managed sample copy is unavailable", async () => {
  const prepare = vi.fn();
  dvc.purge.mockRejectedValueOnce(new Error("offline cache"));
  await local(async (env) => {
    await expect(rehearse(env, crypto.randomUUID(), undefined, prepare)).rejects.toThrow(
      "offline cache",
    );
    expect((await env.bucket.list({ prefix: "" })).objects).toEqual([]);
  });
  expect(prepare).not.toHaveBeenCalled();
  expect(dvc.dispose).toHaveBeenCalledOnce();
}, 30000);

it("refuses to finish when object cleanup cannot be verified", async () => {
  await local(async (env) => {
    env.bucket.delete = async () => {};
    env.bucket.put = async (key, bytes) => {
      const write = bytes.slice();
      env.bucket.get = async (candidate) => (candidate === key ? write : null);
      throw new Error("upload outcome unknown");
    };
    await expect(rehearse(env)).rejects.toThrow("object cleanup");
    expect(dvc.dispose).toHaveBeenCalledOnce();
  });
}, 15000);

it("leaves an existing object untouched when a generated key collides", async () => {
  await local(async (env) => {
    env.bucket.get = async () => new Uint8Array(1);
    env.bucket.put = vi.fn();
    env.bucket.delete = vi.fn();
    await expect(rehearse(env)).rejects.toThrow("object collision");
    expect(env.bucket.put).not.toHaveBeenCalled();
    expect(env.bucket.delete).not.toHaveBeenCalled();
  });
}, 15000);

it.each(["public", "history", "base"])(
  "blocks an unsafe cloud target before writes (%s)",
  async (problem) => {
    vi.stubEnv("NEON_API_KEY", "fixture");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "fixture");
    vi.stubEnv("NEON_ORG_ID", "fixture");
    vi.stubEnv("REHEARSAL_ACCOUNT_ID", "a".repeat(32));
    const calls = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.method).toBeUndefined();
      if (url.endsWith("/managed"))
        return Response.json({ success: true, result: { enabled: problem === "public" } });
      if (url.endsWith("/custom")) return Response.json({ success: true, result: { domains: [] } });
      if (url.includes("?org_id="))
        return Response.json({
          projects: [
            {
              name: "inbox-signal-rehearsal",
              id: "fixture",
              org_id: "fixture",
              history_retention_seconds: problem === "history" ? 0 : 21600,
            },
          ],
        });
      return Response.json({ branches: [{ default: true, name: "unexpected" }] });
    });
    vi.stubGlobal("fetch", calls);
    const run = vi.fn();
    await expect(cloud(run)).rejects.toThrow(
      { public: "private R2", history: "synthetic Neon project", base: "Neon base" }[problem],
    );
    expect(run).not.toHaveBeenCalled();
  },
);
