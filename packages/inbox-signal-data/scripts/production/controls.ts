import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import postgres from "postgres";
import { check, RehearsalError } from "../rehearsal/stores";
import { verifyDiagnostics } from "./diagnostics";
import { policy, policyState, type Control } from "./policy";

const name = "inbox-signal-production";
const upgrade = process.argv[2] === "proton-migration";
const initialize = process.argv[2] === "initialize";

async function request(url: string, token: string, rules?: unknown) {
  const response = await fetch(url, {
    method: rules ? "PUT" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: rules ? JSON.stringify({ rules }) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  check(response.ok, `provider HTTP ${response.status}`);
  return response.json();
}

async function retention(account: string, token: string) {
  check(/^[a-f0-9]{32}$/.test(account), "Cloudflare account");
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${name}`;
  async function cf(path: string, rules?: unknown) {
    const body = await request(root + path, token, rules);
    check(body.success === true, "R2 response");
    return body.result;
  }
  check(
    (await cf("")).name === name &&
      (await cf("/domains/managed")).enabled === false &&
      (await cf("/domains/custom")).domains.length === 0,
    "private bucket",
  );
  if (process.argv[2] === "diagnostics") {
    await verifyDiagnostics((path) => request(root + path, token), Date.now());
    return;
  }
  const state = async (control: Control) => policyState(control, (await cf(`/${control}`)).rules);
  const controls = ["lock", "lifecycle"] as const;
  for (const control of controls)
    check((await state(control)) !== "drift", `unexpected ${control} rules`);
  for (const control of controls) {
    if (initialize && (await state(control)) === "initial") {
      check((await cf("/objects?limit=1")).length === 0, "bucket already in use");
      await cf(`/${control}`, policy[control]);
    }
    check((await state(control)) === "verified", `${control} verification`);
  }
}

async function database(org: string, token: string) {
  const api = (path: string) => request(`https://console.neon.tech/api/v2/projects${path}`, token);
  const projects = (await api(`?org_id=${encodeURIComponent(org)}&search=${name}`)).projects.filter(
    (p: { name: string }) => p.name === name,
  );
  const project = projects[0];
  check(
    projects.length === 1 && project.org_id === org && project.history_retention_seconds === 21600,
    "Neon identity and history",
  );
  const root = `/${project.id}`;
  const branches = (await api(`${root}/branches`)).branches;
  const branch = branches.find((b: { default: boolean }) => b.default);
  check(branch?.name === "production" && !branch.parent_id, "Neon root");
  const endpoints = (await api(`${root}/branches/${branch.id}/endpoints`)).endpoints;
  check(
    endpoints.length === 1 &&
      endpoints[0].branch_id === branch.id &&
      endpoints[0].type === "read_write",
    "Neon endpoint",
  );
  const query = new URLSearchParams({
    branch_id: branch.id,
    endpoint_id: endpoints[0].id,
    pooled: "false",
    database_name: "inbox_signal_production",
    role_name: "inbox_signal_owner",
  });
  const url = new URL((await api(`${root}/connection_uri?${query}`)).uri);
  check(
    url.protocol === "postgresql:" &&
      url.hostname.endsWith(".neon.tech") &&
      url.hostname.split(".")[0] === endpoints[0].id &&
      url.pathname === "/inbox_signal_production" &&
      url.username === "inbox_signal_owner",
    "Neon connection",
  );
  url.search = "";
  const sql = postgres(url.toString(), {
    max: 1,
    ssl: { rejectUnauthorized: true },
    connect_timeout: 30,
    onnotice: () => {},
  });
  try {
    const migrations = { migrationsFolder: "drizzle" };
    const files = readMigrationFiles(migrations);
    const tables =
      await sql`SELECT tablename FROM pg_tables WHERE schemaname IN ('public','drizzle')`;
    if (initialize && tables.length === 0) {
      check(files.length === 3, "unexpected bootstrap migrations");
      await migrate(drizzle(sql), migrations);
    }
    const history = async () =>
      sql`SELECT hash,created_at FROM drizzle.__drizzle_migrations ORDER BY created_at`;
    const applied = await history();
    const matches = (rows: typeof applied) =>
      rows.every(
        (row, i) =>
          files[i]?.hash === row.hash && files[i]?.folderMillis === Number(row.created_at),
      );
    const pending =
      upgrade &&
      applied.length === 2 &&
      files.length === 3 &&
      files[2]?.sql.length === 1 &&
      files[2]?.sql[0]?.trim() ===
        `ALTER TYPE "public"."mailbox_provider" ADD VALUE 'proton_bridge';`;
    check((pending || files.length === applied.length) && matches(applied), "migration history");
    const constraints =
      await sql`SELECT conname FROM pg_constraint WHERE conrelid='public.audit_event'::regclass
      AND conname='audit_event_content_free_check' AND convalidated`;
    const triggers =
      await sql`SELECT tgname FROM pg_trigger WHERE tgrelid='public.audit_event'::regclass
      AND tgenabled IN ('O','A') AND tgfoid='public.reject_audit_event_mutation()'::regprocedure`;
    check(
      constraints.length === 1 &&
        ["delete", "update", "truncate"].every((action) =>
          triggers.some((row) => row.tgname === `audit_event_reject_${action}`),
        ),
      "audit enforcement",
    );
    if (pending) {
      await migrate(drizzle(sql), migrations);
      const final = await history();
      check(final.length === files.length && matches(final), "migration readback");
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

try {
  const diagnostics = process.argv[2] === "diagnostics";
  check(
    process.argv.length === 3 &&
      (initialize || upgrade || diagnostics || process.argv[2] === "verify"),
    "mode",
  );
  const {
    INBOX_ACCOUNT: account,
    NEON_API_KEY: neon,
    NEON_ORG_ID: org,
    CLOUDFLARE_API_TOKEN: cf,
  } = process.env;
  check(account && cf && (diagnostics || (neon && org)), "infrastructure config");
  await retention(account, cf);
  if (diagnostics) {
    console.log("Synthetic diagnostics, retention ages and temporary cleanup verified");
  } else {
    check(neon && org, "Neon config");
    console.log("Private R2, lock and lifecycle verified");
    await database(org, neon);
    console.log("Neon history, migrations and audit controls verified");
  }
} catch (error) {
  console.error(
    "Production controls failed",
    error instanceof RehearsalError ? error.message : "store operation",
  );
  process.exitCode = 1;
}
