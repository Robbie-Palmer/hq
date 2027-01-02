import { existsSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { policy } from "../scripts/production/policy";
import { withBridge } from "../scripts/production/mac-status";

const f = vi.hoisted(() => ({
  sql: vi.fn(),
  migrate: vi.fn(),
  run: vi.fn(),
  account: "a".repeat(32),
}));
vi.mock("postgres", () => ({ default: () => Object.assign(f.sql, { end: vi.fn() }) }));
vi.mock("drizzle-orm/postgres-js", () => ({ drizzle: () => ({}) }));
vi.mock("drizzle-orm/postgres-js/migrator", () => ({ migrate: f.migrate }));
vi.mock("node:child_process", () => ({ execFileSync: f.run, execFile: vi.fn() }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: (file: string, encoding: BufferEncoding) => {
      if (String(file).endsWith("terraform.tfvars"))
        return `cloudflare_account_id = "${f.account}"`;
      if (!String(file).includes("drizzle/")) throw Error("Unexpected file");
      return fs.readFileSync(file, encoding);
    },
  };
});

const argv = process.argv,
  code = process.exitCode;
const api = vi.fn();
const log = vi.fn();
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal("fetch", api);
  vi.spyOn(console, "log").mockImplementation(log);
  vi.spyOn(console, "error").mockImplementation(log);
  for (const key of ["INBOX_ACCOUNT", "CLOUDFLARE_API_TOKEN", "NEON_API_KEY", "NEON_ORG_ID"])
    vi.stubEnv(key, key === "INBOX_ACCOUNT" ? f.account : "fixture");
});
afterEach(() => {
  process.argv = argv;
  process.exitCode = code;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function invoke(load: () => Promise<unknown>, ...args: string[]) {
  vi.resetModules();
  process.exitCode = 0;
  process.argv = ["node", "fixture", ...args];
  await load();
  return Number(process.exitCode);
}

const controls = () => import("../scripts/production/controls");
const verify = () => import("../scripts/production/verify-worker");
const trigger = () => import("../scripts/production/trigger");
const key = () => import("../scripts/production/key");
const production = "inbox-signal-production";
const ok = (result: unknown) => Response.json({ success: true, result });

function stores() {
  const files = readMigrationFiles({ migrationsFolder: "drizzle" });
  const history = files.map((m) => ({ hash: m.hash, created_at: m.folderMillis }));
  const applied = history.slice(0, 2);
  f.migrate.mockImplementation(() => applied.splice(0, applied.length, ...history));
  f.sql.mockImplementation(([sql]: string[]) => {
    if (sql?.includes("pg_tables")) return [{ tablename: "audit_event" }];
    if (sql?.includes("__drizzle_migrations")) return applied.slice();
    if (sql?.includes("pg_constraint")) return [{}];
    if (sql?.includes("pg_trigger"))
      return ["update", "delete", "truncate"].map((action) => ({
        tgname: `audit_event_reject_${action}`,
      }));
    throw Error("Unexpected SQL");
  });
  api.mockImplementation((url: string, options: RequestInit) => {
    if (options.method !== "GET" || options.redirect !== "error") throw Error();
    const path = new URL(url).pathname;
    if (path.endsWith(production)) return ok({ name: production });
    if (path.endsWith("/managed")) return ok({ enabled: false });
    if (path.endsWith("/custom")) return ok({ domains: [] });
    if (path.endsWith("/lock")) return ok({ rules: policy.lock });
    if (path.endsWith("/lifecycle")) return ok({ rules: policy.lifecycle });
    return neonResponse(path);
  });
  return applied;
}
function neonResponse(path: string) {
  if (path.endsWith("/projects"))
    return Response.json({
      projects: [
        { id: "test", name: production, org_id: "fixture", history_retention_seconds: 21600 },
      ],
    });
  if (path.endsWith("/branches"))
    return Response.json({ branches: [{ id: "root", default: true, name: "production" }] });
  if (path.endsWith("/endpoints"))
    return Response.json({
      endpoints: [{ id: "ep-test", branch_id: "root", type: "read_write" }],
    });
  if (path.endsWith("/connection_uri"))
    return Response.json({
      uri: "postgresql://inbox_signal_owner@ep-test.neon.tech/inbox_signal_production",
    });
  throw Error();
}
it("only applies the reviewed provider migration on the expected history and reads it back", async () => {
  stores();
  expect(await invoke(controls, "verify")).toBe(1);
  expect(f.migrate).not.toHaveBeenCalled();
  expect(await invoke(controls, "proton-migration")).toBe(0);
  expect(await invoke(controls, "proton-migration")).toBe(0);
  expect(await invoke(controls, "verify")).toBe(0);
  expect(f.migrate).toHaveBeenCalledOnce();
});
it("refuses a divergent journal, missing audit triggers or public storage before migration", async () => {
  const applied = stores();
  applied.reverse();
  expect(await invoke(controls, "proton-migration")).toBe(1);
  applied.reverse();
  f.sql
    .mockReturnValueOnce([{}])
    .mockReturnValueOnce(applied)
    .mockReturnValueOnce([{}])
    .mockReturnValueOnce([]);
  expect(await invoke(controls, "proton-migration")).toBe(1);
  expect(log).toHaveBeenCalledWith("Production controls failed", "audit enforcement");
  api.mockReturnValueOnce(ok({ name: production })).mockReturnValueOnce(ok({ enabled: true }));
  expect(await invoke(controls, "proton-migration")).toBe(1);
  expect(f.migrate).not.toHaveBeenCalled();
});
it("requires an untriggered, unlogged deployment with only the expected bindings", async () => {
  const secret = { name: "INBOX_SIGNAL_KEK_V1", type: "secret_text" };
  const settings = {
    bindings: [{ name: "ARCHIVE", type: "r2_bucket", bucket_name: production }, secret],
    logpush: false,
    tail_consumers: [],
  };
  const values: Record<string, unknown> = {
    records: [],
    routes: [],
    subdomain: { enabled: false, previews_enabled: false },
    schedules: { schedules: [] },
    settings,
    "script-settings": { observability: null, logpush: false },
    secrets: [secret],
    deployments: { deployments: [{ versions: [{ percentage: 100, version_id: "test" }] }] },
  };
  api.mockImplementation((url: string) =>
    ok(values[new URL(url).pathname.split("/").at(-1) ?? ""]),
  );
  expect(await invoke(verify)).toBe(0);
  for (const [field, bad] of Object.entries({
    records: [{}],
    routes: [{}],
    subdomain: { enabled: true },
    schedules: { schedules: [{}] },
    settings: { ...settings, bindings: [...settings.bindings, secret] },
    "script-settings": { observability: { enabled: true }, logpush: false },
    secrets: [],
    deployments: { deployments: [] },
  })) {
    const original = values[field];
    values[field] = bad;
    expect(await invoke(verify), field).toBe(1);
    values[field] = original;
  }
});
it("removes only the matching synthetic schedule and refuses collisions", async () => {
  let schedules: unknown[] = [];
  api.mockImplementation((_url: string, options: RequestInit) => {
    if (options.method === "PUT") schedules = JSON.parse(String(options.body));
    return ok({ schedules });
  });
  const slot = String((Math.floor(Date.now() / 60000) + 4) * 60);
  expect(await invoke(trigger, "install", "1")).toBe(1);
  expect(api).not.toHaveBeenCalled();
  expect(await invoke(trigger, "install", slot)).toBe(0);
  expect(schedules).toHaveLength(2);
  expect(await invoke(trigger, "install", slot)).toBe(1);
  expect(await invoke(trigger, "remove", slot)).toBe(0);
  expect(schedules).toHaveLength(0);
  expect(await invoke(trigger, "remove", slot)).toBe(0);
  schedules = [{ cron: "* * * * *" }];
  expect(await invoke(trigger, "remove", slot)).toBe(1);
  expect(schedules).toHaveLength(1);
});
it("checks the key by name and only writes to an empty isolated config via stdin", async () => {
  vi.stubEnv("INBOX_SIGNAL_DOPPLER", "/fixture/bin/doppler");
  vi.stubEnv("PATH", "/untrusted");
  let provisioned = false,
    inherited = false;
  f.run.mockImplementation((_name: string, args: string[], options: { input?: string }) => {
    if (args[0] === "configs")
      return JSON.stringify({
        project: "personal-site",
        name: "ops_inbox_signal_production",
        environment: "ops",
        inheritable: inherited,
        inherits: [],
        inheritedBy: [],
      });
    if (args.includes("--only-names")) return provisioned ? '{"INBOX_SIGNAL_KEK_V1":null}' : "{}";
    if (args.includes("masked") && options.input && !provisioned) {
      provisioned = true;
      return "";
    }
    throw Error();
  });
  expect(await invoke(key, "verify")).toBe(1);
  expect(await invoke(key, "initialize")).toBe(0);
  expect(await invoke(key, "initialize")).toBe(0);
  inherited = true;
  expect(await invoke(key, "initialize")).toBe(1);
  expect(f.run.mock.calls.filter(([, args]) => args.includes("set"))).toHaveLength(1);
  for (const [program, , options] of f.run.mock.calls) {
    expect(program).toBe("/fixture/bin/doppler");
    expect(options.env).toEqual({ HOME: process.env.HOME, PATH: "/usr/bin:/bin" });
  }
});
it.each([undefined, "doppler", "../bin/doppler", "/fixture/other"])(
  "rejects an invalid mise Doppler path (%s) before invoking a command",
  async (path) => {
    vi.stubEnv("INBOX_SIGNAL_DOPPLER", path);
    expect(await invoke(key, "verify")).toBe(1);
    expect(f.run).not.toHaveBeenCalled();
  },
);
it("isolates the Mac launcher's temporary files and removes them on failure", () => {
  vi.stubEnv("TMPDIR", "/untrusted");
  let directory = "";
  f.run.mockImplementationOnce((_program, _args, { env }) => {
    directory = env.TMPDIR;
    expect(dirname(directory)).toBe(userInfo().homedir);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    throw new Error("fixture failure");
  });
  expect(() => withBridge(Buffer.from("synthetic"), false)).toThrow("fixture failure");
  expect(existsSync(directory)).toBe(false);
});
it("resolves a separate adapter credential only in the approved import child", () => {
  const bridge = { title: "Proton Mail Bridge Mac" };
  const signer = { title: "Inbox Signal Mac Import" };
  const certificate = Buffer.from("synthetic");
  f.run.mockReturnValueOnce(JSON.stringify({ items: [bridge] })).mockReturnValueOnce("STATUS_OK");
  expect(withBridge(certificate, false)).toBe(true);
  const directory = f.run.mock.calls[0]?.[2].env.TMPDIR;
  expect(f.run.mock.calls[1]?.[2].env.TMPDIR).toBe(directory);
  expect(existsSync(directory)).toBe(false);
  expect(f.run.mock.calls[1]?.[2].env.IMPORT_KEY).toBeUndefined();
  f.run.mockReturnValueOnce(JSON.stringify({ items: [bridge, signer, signer] }));
  expect(withBridge(certificate, true)).toBe(false);
  f.run
    .mockReturnValueOnce(JSON.stringify({ items: [bridge, signer] }))
    .mockReturnValueOnce("IMPORT_OK");
  expect(withBridge(certificate, true)).toBe(true);
  expect(f.run.mock.calls[4]?.[2].env.IMPORT_KEY).toMatch(/^pass:\/\//);
});
