import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkItemDetailsCache } from "../src/details-cache.js";
import { cachedFetch } from "../src/read-cache.js";

const config = { apiUrl: new URL("https://example.test/"), accessHeaders: {} };
const details = createWorkItemDetailsCache({ WORK_GRAPH_CACHE_DIR: "" });
const url = new URL("api/work-items", config.apiUrl).href;
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "wg-cache-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function page(id: string) {
  return Response.json({ id }, {
    headers: { "X-Work-Graph-Cache-Until": String(Date.now() + 45000) },
  });
}

it("does not republish an older snapshot after a concurrent mutation", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const delayed = cachedFetch(config, root, details, false, async () => {
    await waiting;
    return page("old");
  });
  const pending = delayed(url);
  const live = vi.fn(async () => page("new"));
  const client = cachedFetch(config, root, details, false, live);
  await client(url, { method: "POST" });
  release();
  await pending;
  expect(await (await client(url)).json()).toEqual({ id: "new" });
  expect(live).toHaveBeenCalledTimes(2);
});

it("continues live when the cache directory is unavailable", async () => {
  const file = join(root, "file");
  await writeFile(file, "");
  const send = vi.fn(async () => page("live"));
  const client = cachedFetch(config, file, details, false, send);
  await client(url);
  await client(url);
  expect(send).toHaveBeenCalledTimes(2);
});

it("releases reservations after a failed request or uncacheable response", async () => {
  const send = vi.fn(async () => page("live"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const client = cachedFetch(config, root, details, false, send);
  await expect(client(url)).rejects.toThrow("offline");
  expect((await client(url)).status).toBe(503);
  await client(url);
  await client(url);
  expect(send).toHaveBeenCalledTimes(3);
});
