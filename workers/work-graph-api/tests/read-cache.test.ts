import { describe, expect, it, vi } from "vitest";
import { createWorkGraphApp, type WorkGraphApiRepository } from "../src/app";
import { ReadCache, readLifetime } from "../src/read-cache";

function fixture(databaseMetrics?: { queryCount: number; resultRowCount: number; resultBytesEstimated: number }) {
  const entries = new Map<string, Response>();
  const edge = {
    match: async (key: Request) => entries.get(key.url)?.clone(),
    put: async (key: Request, value: Response) => entries.set(key.url, value),
  } as unknown as Cache;
  let etag = "before";
  const bucket = {
    head: async () => ({ etag }),
    put: async () => { etag = crypto.randomUUID(); },
  } as unknown as R2Bucket;
  const cache = new ReadCache(bucket, "version", async () => edge);
  const listWorkItemPage = vi.fn(async () => []);
  const repository = { listWorkItemPage } as unknown as WorkGraphApiRepository;
  const app = createWorkGraphApp(repository, { readCache: cache, databaseMetrics });
  const get = (mode = "read", client = "client-one", query = "", jwt = "") =>
    app.request(`/api/work-items${query}`, {
      headers: { "X-Work-Graph-Cache": mode, "CF-Access-Client-Id": client, "CF-Access-Jwt-Assertion": jwt },
    });
  return { get, listWorkItemPage, cache, entries, bucket };
}

describe("authorized display read cache", () => {
  it("reports cache hits under the endpoint with zero database queries", async () => {
    const metrics = { queryCount: 1, resultRowCount: 0, resultBytesEstimated: 0 };
    const { get, listWorkItemPage } = fixture(metrics);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const miss = await get();
      metrics.queryCount = 0;
      const hit = await get();
      expect(listWorkItemPage).toHaveBeenCalledOnce();
      expect(hit.headers.get("X-Request-Id")).not.toBe(miss.headers.get("X-Request-Id"));
      expect(info).toHaveBeenCalledTimes(2);
      expect(info).toHaveBeenLastCalledWith(expect.objectContaining({
        event: "request_usage",
        route: "/api/work-items",
        requestId: hit.headers.get("X-Request-Id"),
        databaseQueryCount: 0,
        responseBytes: (await hit.arrayBuffer()).byteLength,
        status: 200,
      }));
    } finally {
      info.mockRestore();
    }
  });

  it("reuses rotated service assertions only within the same identity", async () => {
    const { get, listWorkItemPage } = fixture();
    const read = (iat: number, commonName: string, sub = "") => {
      const claims = { iss: "team", aud: ["app"], sub, common_name: commonName, iat, exp: iat + 60 };
      return get("read", "", "", `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`);
    };
    expect((await read(1, "service")).headers.get("X-Work-Graph-Cache-Status")).toBe("miss");
    expect((await read(2, "service")).headers.get("X-Work-Graph-Cache-Status")).toBe("hit");
    await read(3, "other");
    await read(4, "service", "user");
    await read(5, "service", "user");
    await get("read", "", "", "invalid");
    expect(listWorkItemPage).toHaveBeenCalledTimes(5);
  });

  it("isolates callers and queries, honors refresh, and invalidates generations", async () => {
    const { get, listWorkItemPage, cache, entries } = fixture();
    const first = await get();
    const hit = await get();
    expect(first.status).toBe(200);
    expect(await hit.json()).toEqual(await first.json());
    expect(hit.headers.get("Cache-Control")).toContain("no-store");
    expect(hit.headers.get("X-Work-Graph-Cache-Until")).toBe(first.headers.get("X-Work-Graph-Cache-Until"));
    expect(listWorkItemPage).toHaveBeenCalledTimes(1);
    await get("read", "client-two");
    await get("read", "client-one", "?limit=2");
    await get("refresh");
    await get("live");
    expect(listWorkItemPage).toHaveBeenCalledTimes(5);
    await cache.invalidate();
    await get();
    expect(listWorkItemPage).toHaveBeenCalledTimes(6);
    expect([...entries.keys()].join()).not.toContain("client-one");
  });

  it("bypasses failed storage and never stores validation errors", async () => {
    const { get, bucket, entries, listWorkItemPage } = fixture();
    expect((await get("read", "client-one", "?limit=-1")).status).toBe(422);
    expect(entries.size).toBe(0);
    vi.spyOn(bucket, "head").mockRejectedValue(new Error("offline"));
    expect((await get()).status).toBe(200);
    expect(listWorkItemPage).toHaveBeenCalledOnce();
    expect(entries.size).toBe(0);
  });

  it("keeps leases, detail snapshots and evidence live", () => {
    for (const suffix of ["leases", "details", "notes", "evidence", "pull-requests"]) {
      expect(readLifetime(`/api/work-items/t/${suffix}`)).toBe(0);
    }
    expect(readLifetime("/api/work-items")).toBe(45);
    expect(readLifetime("/api/critical-path")).toBe(300);
    expect(readLifetime("/api/work-items/t/dependencies")).toBe(300);
    expect(readLifetime("/api/work-items/t/contexts")).toBe(3600);
    expect(readLifetime("/api/knowledge-scopes")).toBe(86400);
  });
});

it("serves an edge hit without touching the Hyperdrive binding", async () => {
  const { default: worker } = await import("../src/index");
  const { bucket } = fixture();
  const database = vi.fn(() => { throw new Error("unexpected database connection"); });
  vi.stubGlobal("caches", {
    open: async () => ({
      match: async () => Response.json({ items: [], nextCursor: null }, {
        headers: { "X-Work-Graph-Cache-Until": String(Date.now() + 10000) },
      }),
    }),
  });
  try {
    const request = new Request("https://example.com/api/work-items", {
      headers: { "X-Work-Graph-Cache": "read" },
    }) as Parameters<typeof worker.fetch>[0];
    const response = await worker.fetch(request, {
      ANALYTICS: bucket, WORKER_VERSION: { id: "test" },
      get HYPERDRIVE(): Hyperdrive { return database(); },
    }, {} as ExecutionContext);
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Work-Graph-Cache-Status")).toBe("hit");
    expect(database).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("sanitizes a lazy Hyperdrive failure inside the real queue route", async () => {
  const { default: worker } = await import("../src/index");
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    const request = new Request("https://example.com/api/work-items") as Parameters<typeof worker.fetch>[0];
    const response = await worker.fetch(request, {
      get HYPERDRIVE(): Hyperdrive { throw new Error("private connection details"); },
    }, {} as ExecutionContext);
    expect(response.status).toBe(500);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({
      route: "/api/work-items",
      exceptionClass: "internal_error",
      requestId: response.headers.get("X-Request-Id"),
    }));
    expect(await response.text()).not.toContain("private connection details");
    expect(JSON.stringify([error.mock.calls, info.mock.calls])).not.toContain("private connection details");
  } finally {
    error.mockRestore();
    info.mockRestore();
  }
});
