import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Fetch } from "./client.js";
import type { WorkGraphClientConfig } from "./config.js";
import type { WorkItemDetailsCache } from "./details-cache.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export const cacheNamespace = (config: WorkGraphClientConfig) =>
  digest(JSON.stringify([config.apiUrl.href, config.accessHeaders]));

async function publish(directory: string, path: string, data: string) {
  const temp = join(directory, `${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(temp, data, { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

async function readEntry(file: string, key: string, generation: string) {
  try {
    const entry = JSON.parse(await readFile(file, "utf8"));
    if (entry.key === key && entry.generation === generation &&
        Number.isSafeInteger(entry.until) && entry.until > Date.now() &&
        typeof entry.body === "string") {
      JSON.parse(entry.body);
      return new Response(entry.body, { headers: { "Content-Type": "application/json" } });
    }
  } catch {
    // Missing, unreadable and malformed cache files are misses.
  }
}

async function storeEntry(
  response: Response, file: string, key: string, generation: string, fresh: boolean,
) {
  const until = Number(response.headers.get("X-Work-Graph-Cache-Until"));
  if (response.status === 200 && until > Date.now() && until <= Date.now() + 86400000 &&
      response.headers.get("Content-Type")?.includes("application/json")) {
    try {
      const body = await response.clone().text();
      JSON.parse(body);
      await publish(dirname(file), file, JSON.stringify({ key, generation, until, body }));
    } catch {
      // The SDK handles any invalid response from the API.
    }
  } else if (fresh) {
    await rm(file, { force: true }).catch(() => undefined);
  }
}

// Only CLI display reads opt in. The Worker supplies the absolute expiry so
// a local hit cannot extend an older edge entry by another full lifetime.
export function cachedFetch(
  config: WorkGraphClientConfig,
  directory: string | undefined,
  details: WorkItemDetailsCache,
  fresh: boolean,
  send: Fetch = fetch,
): Fetch {
  if (!directory) return send;
  const namespace = cacheNamespace(config);
  const root = join(directory, "reads-v1", namespace);
  const generationFile = join(root, "generation");
  async function invalidate(path: string) {
    await publish(root, generationFile, randomUUID());
    const id = /^api\/work-items\/([^/]+)/.exec(path)?.[1];
    if (id) await details.remove(namespace, decodeURIComponent(id));
  }
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname.slice(config.apiUrl.pathname.length);
    if (request.method !== "GET") {
      try {
        return await send(request);
      } finally {
        // Even a transport failure can follow a successful commit.
        await invalidate(path);
      }
    }
    if (!/^api\/(?:work-items|critical-path|knowledge-scopes(?:\/[^/]+)?|knowledge-scope-relationships|work-items\/[^/]+\/(?:contexts|dependencies))$/.test(path)) {
      return send(request);
    }
    const generation = await readFile(generationFile, "utf8").catch(() => "initial");
    const key = digest(request.url);
    // Bound the number of files even with many different query strings.
    const file = join(root, `${key.slice(0, 2)}.json`);
    if (!fresh) {
      const hit = await readEntry(file, key, generation);
      if (hit) return hit;
    }
    request.headers.set("X-Work-Graph-Cache", fresh ? "refresh" : "read");
    const response = await send(request);
    await storeEntry(response, file, key, generation, fresh);
    return response;
  };
}
