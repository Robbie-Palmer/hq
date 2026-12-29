import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { Fetch } from "./client.js";
import type { WorkGraphClientConfig } from "./config.js";
import type { WorkItemDetailsCache } from "./details-cache.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export const cacheNamespace = (config: WorkGraphClientConfig) =>
  digest(JSON.stringify([config.apiUrl.href, config.accessHeaders]));

// Open only for a local operation. Never hold a transaction during HTTP or
// while waiting for another CLI process. Cache failures fall back to live reads.
function withCache<T>(root: string, action: (db: DatabaseSync) => T): T | undefined {
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(root, "reads.sqlite"));
    try {
      db.exec(`PRAGMA busy_timeout = 100;
        CREATE TABLE IF NOT EXISTS reads (
          key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL, body TEXT
        )`);
      return action(db);
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

function reserve(root: string, key: string, owner: string, fresh: boolean) {
  return withCache(root, (db) => {
    const now = Date.now();
    if (!fresh) {
      const entry = db.prepare("SELECT body FROM reads WHERE key = ? AND expires > ?").get(key, now);
      if (entry?.body === null) return "waiting";
      if (typeof entry?.body === "string") {
        JSON.parse(entry.body);
        return new Response(entry.body, { headers: { "Content-Type": "application/json" } });
      }
    }
    // A new refresh supersedes an older fill. An abandoned fill is reclaimable.
    const result = db.prepare(`INSERT INTO reads VALUES (?, ?, ?, NULL)
      ON CONFLICT(key) DO UPDATE SET owner=excluded.owner, expires=excluded.expires, body=NULL
      WHERE reads.expires <= ? OR ? = 1`).run(key, owner, now + 5000, now, Number(fresh));
    return result.changes ? "owner" : "waiting";
  });
}

async function store(root: string, key: string, owner: string, response: Response) {
  const until = Number(response.headers.get("X-Work-Graph-Cache-Until"));
  if (response.status !== 200 || !Number.isSafeInteger(until) ||
      until <= Date.now() || until > Date.now() + 86400000 ||
      !response.headers.get("Content-Type")?.includes("application/json")) return;
  try {
    const body = await response.clone().text();
    JSON.parse(body);
    withCache(root, (db) => {
      // A write or newer refresh can revoke ownership during the fetch.
      db.prepare("UPDATE reads SET expires=?, body=? WHERE key=? AND owner=?")
        .run(until, body, key, owner);
      db.prepare(`DELETE FROM reads WHERE expires <= ? OR key IN
        (SELECT key FROM reads WHERE body IS NOT NULL ORDER BY rowid DESC LIMIT -1 OFFSET 256)`)
        .run(Date.now());
    });
  } catch {
    // The SDK handles invalid responses.
  }
}

async function displayRead(root: string, request: Request, fresh: boolean, send: Fetch) {
  const key = digest(request.url);
  const owner = randomUUID();
  let entry = reserve(root, key, owner, fresh);
  for (let i = 0; entry === "waiting" && i < 10; i++) {
    await delay(100);
    entry = reserve(root, key, owner, false);
  }
  if (entry instanceof Response) return entry;
  request.headers.set("X-Work-Graph-Cache", fresh ? "refresh" : "read");
  if (entry !== "owner") return send(request);
  try {
    const response = await send(request);
    await store(root, key, owner, response);
    return response;
  } finally {
    withCache(root, (db) => db.prepare("DELETE FROM reads WHERE key=? AND owner=? AND body IS NULL")
      .run(key, owner));
  }
}

export function cachedFetch(
  config: WorkGraphClientConfig,
  directory: string | undefined,
  details: WorkItemDetailsCache,
  fresh: boolean,
  send: Fetch = fetch,
): Fetch {
  if (!directory) return send;
  const namespace = cacheNamespace(config);
  const root = join(directory, "reads-v2", namespace);
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname.slice(config.apiUrl.pathname.length);
    if (request.method !== "GET") {
      try {
        return await send(request);
      } finally {
        // Even a transport failure can follow a successful commit.
        withCache(root, (db) => db.exec("DELETE FROM reads"));
        const id = /^api\/work-items\/([^/]+)/.exec(path)?.[1];
        if (id) await details.remove(namespace, decodeURIComponent(id));
      }
    }
    if (!/^api\/(?:work-items|critical-path|knowledge-scopes(?:\/[^/]+)?|knowledge-scope-relationships|work-items\/[^/]+\/(?:contexts|dependencies))$/.test(path)) {
      return send(request);
    }
    return displayRead(root, request, fresh, send);
  };
}
