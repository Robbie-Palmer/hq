import { createHash } from "node:crypto";
import type { WorkGraphAuthorizationIdentity } from "./app";

// Cache bodies stay in a named edge cache. R2 holds only a random generation
// so mutations invalidate reads at every location, including in-flight fills.
const generationKey = "api-cache/v1/generation";
const expiresHeader = "X-Work-Graph-Cache-Until";

export function readLifetime(path: string): number {
  if (path === "/api/work-items") return 45;
  if (path === "/api/critical-path" ||
      /^\/api\/work-items\/[^/]+\/dependencies$/.test(path)) return 300;
  if (/^\/api\/work-items\/[^/]+\/contexts$/.test(path)) return 3600;
  if (/^\/api\/knowledge-scopes(?:\/[^/]+)?$/.test(path) ||
      path === "/api/knowledge-scope-relationships") return 86400;
  return 0;
}

// Access authenticates before this Worker; these claims only partition reads
// after authorization. Preserve the entire assertion for non-service tokens.
function accessPartition(assertion: string | null) {
  if (!assertion) return null;
  try {
    const parts = assertion.split(".");
    if (parts.length !== 3 || !parts[1]) return assertion;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (typeof claims.common_name !== "string" || !claims.common_name ||
        typeof claims.iss !== "string" || !claims.iss || !Array.isArray(claims.aud) ||
        !claims.aud.length || claims.sub !== "") return assertion;
    // Service-token assertions are minted repeatedly for the same principal.
    const { iat, exp, nbf, jti, ...stable } = claims;
    return stable;
  } catch {
    return assertion;
  }
}

export class ReadCache {
  constructor(
    private readonly bucket: R2Bucket,
    private readonly version: string,
    private readonly openCache = () => caches.open("work-graph-reads-v1"),
  ) {}

  async invalidate(): Promise<void> {
    try {
      await this.bucket.put(generationKey, crypto.randomUUID());
    } catch {
      // A committed mutation must never be retried because a cache failed.
      console.warn("Work Graph cache invalidation failed");
    }
  }

  async lookup(request: Request, identity: WorkGraphAuthorizationIdentity) {
    const mode = request.headers.get("X-Work-Graph-Cache");
    const url = new URL(request.url);
    const ttl = readLifetime(url.pathname);
    if (!ttl || request.method !== "GET" || (mode !== "read" && mode !== "refresh")) return;
    try {
      const generation = (await this.bucket.head(generationKey))?.etag ?? "initial";
      const cache = await this.openCache();
      const digest = createHash("sha256").update(JSON.stringify([
        this.version, generation, identity.principalId, identity.authorityProfileId,
        accessPartition(request.headers.get("CF-Access-Jwt-Assertion")),
        request.headers.get("CF-Access-Client-Id"),
        request.headers.get("Authorization"), request.headers.get("Cookie"),
        request.url,
      ])).digest("hex");
      const key = new Request(`${url.origin}/__work_graph_cache/${digest}`);
      const hit = mode === "read" ? await cache.match(key) : undefined;
      const expires = hit?.headers.get(expiresHeader);
      if (hit && expires && Number(expires) > Date.now()) {
        return { response: new Response(hit.body, { headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, no-store",
          [expiresHeader]: expires,
          "X-Work-Graph-Cache-Status": "hit",
        } }) };
      }
      const until = String(Date.now() + ttl * 1000);
      return {
        async store(response: Response) {
          if (response.status !== 200 || !response.headers.get("Content-Type")?.includes("application/json")) return;
          try {
            response.headers.set(expiresHeader, until);
            response.headers.set("X-Work-Graph-Cache-Status", mode === "refresh" ? "refresh" : "miss");
            response.headers.set("Cache-Control", "private, no-store");
            await cache.put(key, new Response(response.clone().body, { headers: {
              "Content-Type": "application/json",
              "Cache-Control": `max-age=${ttl}`,
              [expiresHeader]: until,
            } }));
          } catch {
            // Cache availability does not determine API availability.
          }
        },
      };
    } catch {
      return;
    }
  }
}
