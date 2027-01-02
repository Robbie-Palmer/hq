import { afterEach, expect, it, vi } from "vitest";
import { cloud } from "../scripts/rehearsal/stores";
import { catalogue } from "../scripts/private/neon";

const sql = vi.hoisted(() => ({ end: vi.fn(), unsafe: vi.fn(), begin: vi.fn() }));
vi.mock("postgres", () => ({ default: () => sql }));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function rehearsal(problem = "") {
  const removed: string[] = [];
  const created: string[] = [];
  const bucket = new Map<string, ArrayBuffer>();
  const success = (result: unknown) => Response.json({ success: true, result });
  const absent = () => new Response(null, { status: 404 });
  function objects(url: URL, init: RequestInit) {
    const key = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
    switch (key) {
      case "managed":
        return success({ enabled: problem === "public" });
      case "custom":
        return success({ domains: [] });
      case "objects":
        return success([...bucket.keys()].map((key) => ({ key })));
    }
    if (init.method === "PUT") {
      bucket.set(key, new Uint8Array(init.body as Uint8Array).buffer);
      return success({});
    }
    if (init.method === "DELETE") {
      bucket.delete(key);
      return success({});
    }
    return bucket.has(key) ? new Response(bucket.get(key)) : absent();
  }
  function branch(init: RequestInit) {
    if (init.method !== "POST")
      return Response.json({ branches: [{ id: "base", default: true, name: "synthetic-base" }] });
    const { branch } = JSON.parse(String(init.body));
    expect(branch.parent_id).toBe(created.at(-1) ?? "base");
    if (created.length) expect(branch.parent_lsn).toBe("1/A");
    const id = `br-${created.length}`;
    created.push(id);
    return Response.json({ branch: { ...branch, id } });
  }
  function neon(url: URL, init: RequestInit) {
    const path = url.pathname.split("/");
    const name = path.at(-1) ?? "";
    switch (name) {
      case "projects":
        return Response.json({
          projects: [
            {
              name: "inbox-signal-rehearsal",
              id: "fixture",
              org_id: "org",
              history_retention_seconds: 21600,
            },
          ],
        });
      case "branches":
        return branch(init);
      case "endpoints":
        return Response.json({ endpoints: [{ branch_id: path.at(-2), id: "ep-fixture" }] });
      case "connection_uri": {
        const host = problem === "foreign" ? "other" : "ep-fixture";
        return Response.json({
          uri: `postgresql://rehearsal_owner@${host}.neon.tech/inbox_signal_rehearsal`,
        });
      }
    }
    if (!created.includes(name)) throw Error("Unexpected resource");
    if (init.method === "DELETE") removed.push(name);
    return absent();
  }
  vi.stubEnv("NEON_ORG_ID", "org");
  vi.stubEnv("NEON_API_KEY", "synthetic");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "synthetic");
  vi.stubEnv("REHEARSAL_ACCOUNT_ID", "1".repeat(32));
  vi.stubGlobal("fetch", async (value: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    const url = new URL(value);
    if (url.hostname === "api.cloudflare.com") return objects(url, init);
    if (url.hostname === "console.neon.tech") return neon(url, init);
    throw Error("Unexpected destination");
  });
  sql.unsafe.mockImplementation((query: string) => {
    if (query.includes("wal_flush")) return [{ lsn: "1/A" }];
    if (query.includes("pg_tables")) return problem === "populated" ? [{}] : [];
    return { simple: vi.fn() };
  });
  return { removed, created, bucket };
}

it("scopes the restore to the exact checkpoint and removes both branches in reverse order", async () => {
  const state = rehearsal();
  await cloud(async ({ bucket, db, checkpoint }) => {
    await db.exec("SELECT 1");
    const key = "synthetic/object";
    const bytes = new Uint8Array([3, 2, 1]);
    await bucket.put(key, bytes);
    expect(await bucket.get(key)).toEqual(bytes);
    expect((await bucket.list({ prefix: "synthetic/" })).objects).toEqual([{ key }]);
    const restore = await checkpoint();
    await bucket.delete(key);
    expect(await bucket.get(key)).toBeNull();
    const restored = await restore();
    await restored.close();
  });
  expect(state.bucket.size).toBe(0);
  expect(state.removed).toEqual(["br-1", "br-0"]);
  expect(sql.end).toHaveBeenCalledTimes(2);
});
it.each(["public", "foreign", "populated"])(
  "rejects %s stores and cleans up only owned branches",
  async (problem) => {
    const state = rehearsal(problem);
    const run = vi.fn();
    await expect(cloud(run)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(state.removed).toEqual(problem === "public" ? [] : ["br-0"]);
  },
);
it("closes the private connection after both successful and aborted transactions", async () => {
  const run = catalogue(
    "postgresql://inbox_signal_content:fixture@ep-fixture.neon.tech/inbox_signal_production",
  );
  sql.begin.mockImplementation((fn) => fn(sql));
  sql.unsafe.mockResolvedValueOnce([{ ok: true }]).mockRejectedValueOnce(Error("rollback"));
  const query = () => run((q) => q("SELECT $1", ["synthetic"]));
  expect(await query()).toEqual([{ ok: true }]);
  expect(sql.unsafe).toHaveBeenCalledWith("SELECT $1", ["synthetic"]);
  await expect(query()).rejects.toThrow("rollback");
  expect(sql.end).toHaveBeenCalledTimes(2);
});
