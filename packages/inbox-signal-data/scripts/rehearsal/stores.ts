import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";
import type { EncryptedObjectBucket } from "../../src/object-storage";

export class RehearsalError extends Error {}

export function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new RehearsalError(label);
}

export type Database = {
  exec(query: string): Promise<void>;
  rows(query: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
};
export type Archive = Omit<EncryptedObjectBucket, "get"> & {
  put(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
};
export type Environment = {
  db: Database;
  bucket: Archive;
  checkpoint(): Promise<() => Promise<Database>>;
};

function localDatabase(client: PGlite): Database {
  return {
    async exec(query) {
      await client.exec(query);
    },
    async rows(query) {
      return (await client.query<Record<string, unknown>>(query)).rows;
    },
    close: () => client.close(),
  };
}

export async function local(run: (env: Environment) => Promise<void>) {
  const objects = new Map<string, Uint8Array>();
  const client = new PGlite();
  try {
    await run({
      db: localDatabase(client),
      bucket: {
        async put(key, data) {
          objects.set(key, data.slice());
        },
        async get(key) {
          return objects.get(key)?.slice() ?? null;
        },
        async delete(key) {
          objects.delete(key);
        },
        async list({ prefix }) {
          const keys = [...objects.keys()].filter((key) => key.startsWith(prefix));
          return { objects: keys.map((key) => ({ key })), truncated: false };
        },
      },
      async checkpoint() {
        const snapshot = await client.dumpDataDir();
        return async () => localDatabase(new PGlite({ loadDataDir: snapshot }));
      },
    });
  } finally {
    await client.close();
  }
}

const name = "inbox-signal-rehearsal";
const dbName = "inbox_signal_rehearsal";

async function request(url: string, token: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new RehearsalError(`provider HTTP ${response.status}`);
  }
  return response;
}

async function cloudBucket(account: string, token: string): Promise<Archive> {
  check(/^[a-f0-9]{32}$/.test(account), "Cloudflare account");
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${name}`;
  async function api(path: string, init?: RequestInit) {
    const response = await request(root + path, token, init);
    const body = await response.json();
    check(response.ok && body.success, "R2 API");
    return body;
  }
  const managed = await api("/domains/managed");
  const custom = await api("/domains/custom");
  check(managed.result.enabled === false && custom.result.domains.length === 0, "private R2");
  const path = (key: string) => `/objects/${encodeURIComponent(key)}`;
  return {
    async put(key, bytes) {
      await api(path(key), {
        method: "PUT",
        body: bytes,
        headers: { "Content-Type": "application/octet-stream" },
      });
    },
    async get(key) {
      const response = await request(root + path(key), token);
      if (response.status === 404) return null;
      return new Uint8Array(await response.arrayBuffer());
    },
    async delete(key) {
      const response = await request(root + path(key), token, {
        method: "DELETE",
      });
      check(response.ok || response.status === 404, "R2 delete");
    },
    async list({ prefix, cursor }) {
      const query = new URLSearchParams({ prefix });
      if (cursor) query.set("cursor", cursor);
      const body = await api(`/objects?${query}`);
      check(Array.isArray(body.result), "R2 listing");
      const next = body.result_info?.cursor;
      check(!body.result_info?.is_truncated || next, "R2 pagination");
      return {
        objects: body.result.map((o: { key: string }) => {
          check(typeof o.key === "string", "R2 key");
          return { key: o.key };
        }),
        truncated: Boolean(next),
        cursor: next,
      };
    },
  };
}

function connection(uri: string): Database {
  const url = new URL(uri);
  check(
    url.protocol === "postgresql:" &&
      url.hostname.endsWith(".neon.tech") &&
      url.pathname === `/${dbName}` &&
      url.username === "rehearsal_owner",
    "Neon connection target",
  );
  url.search = "";
  const sql = postgres(url.toString(), {
    max: 1,
    ssl: { rejectUnauthorized: true },
    onnotice: () => {},
    connect_timeout: 30,
  });
  return {
    async exec(query) {
      await sql.unsafe(query).simple();
    },
    async rows(query) {
      return Array.from(await sql.unsafe(query));
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}

export async function cloud(run: (env: Environment) => Promise<void>) {
  const {
    NEON_ORG_ID: org,
    NEON_API_KEY: neonToken,
    CLOUDFLARE_API_TOKEN: cfToken,
    REHEARSAL_ACCOUNT_ID: account,
  } = process.env;
  check(org && neonToken && cfToken && account, "infrastructure config");
  const bucket = await cloudBucket(account, cfToken);
  const neon = (path: string, init?: RequestInit) =>
    request(`https://console.neon.tech/api/v2/projects${path}`, neonToken, init);
  async function api(path: string, init?: RequestInit) {
    const response = await neon(path, init);
    check(response.ok, "Neon resource");
    return response.json();
  }
  const matches = (await api(`?org_id=${encodeURIComponent(org)}&search=${name}`)).projects.filter(
    (p: { name: string }) => p.name === name,
  );
  check(
    matches.length === 1 &&
      matches[0].org_id === org &&
      matches[0].history_retention_seconds === 21600,
    "synthetic Neon project",
  );
  const project = `/${matches[0].id}`;
  const branches = `${project}/branches`;
  const base = (await api(branches)).branches.find((b: { default: boolean }) => b.default);
  check(base?.name === "synthetic-base", "Neon base");
  const owned: string[] = [];
  const runId = crypto.randomUUID();
  async function branch(parent: string, lsn?: string) {
    const branchName = (lsn ? "restore-" : "fixture-") + runId;
    const result = await api(branches, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branch: {
          name: branchName,
          parent_id: parent,
          parent_lsn: lsn,
          expires_at: !lsn
            ? undefined
            : new Date(Date.now() + 3600000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        },
        endpoints: [{ type: "read_write" }],
      }),
    });
    const { id, parent_id, name: actual } = result.branch;
    check(
      actual === branchName && parent_id === parent && id !== base.id && /^br-[a-z0-9-]+$/.test(id),
      "Neon branch isolation",
    );
    owned.unshift(id);
    const endpoints = (await api(`${branches}/${id}/endpoints`)).endpoints;
    check(endpoints?.length === 1 && endpoints[0].branch_id === id, "Neon branch endpoint");
    const endpoint = endpoints[0];
    const query = new URLSearchParams({
      branch_id: id,
      endpoint_id: endpoint.id,
      pooled: "false",
      database_name: dbName,
      role_name: "rehearsal_owner",
    });
    const { uri } = await api(`${project}/connection_uri?${query}`);
    check(new URL(uri).hostname.split(".")[0] === endpoint.id, "Neon endpoint isolation");
    return { id, db: connection(uri) };
  }

  async function remove(id: string) {
    const path = `${branches}/${id}`;
    await neon(path, { method: "DELETE" });
    for (let i = 0; i < 60; i++) {
      if ((await neon(path)).status === 404) return;
      await wait(1000);
    }
    throw new RehearsalError("Neon branch cleanup");
  }
  try {
    const { id, db } = await branch(base.id);
    try {
      check(
        (await db.rows("SELECT 1 FROM pg_tables WHERE schemaname='public' LIMIT 1")).length === 0,
        "nonempty fixture branch",
      );
      await run({
        db,
        bucket,
        async checkpoint() {
          const [row] = await db.rows("SELECT pg_current_wal_flush_lsn()::text AS lsn");
          check(typeof row?.lsn === "string", "Neon restore point");
          const lsn = row.lsn;
          return async () => (await branch(id, lsn)).db;
        },
      });
    } finally {
      await db.close();
    }
  } finally {
    let clean = true;
    for (const id of owned) {
      try {
        await remove(id);
      } catch {
        clean = false;
      }
    }
    check(clean, "Neon branch cleanup");
  }
}

export async function migrate(db: Database) {
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  for (const { tag } of journal.entries) {
    await db.exec(readFileSync(`drizzle/${tag}.sql`, "utf8"));
  }
  return journal.entries.at(-1).tag as string;
}
