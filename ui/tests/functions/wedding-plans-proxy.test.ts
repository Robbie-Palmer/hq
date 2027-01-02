import { afterEach, describe, expect, it, vi } from "vitest";
import { proxyTraceTarget } from "../../../functions/api/auth/routing";
import { onRequest } from "../../../functions/api/wedding-plans/[[path]]";

const env = {
  DEPLOYMENT_ENV: "production",
  WEDDING_PLANNER_API_URL: "https://weddings.example.test",
  WEDDING_ACCESS_CLIENT_ID: "test-id",
  WEDDING_ACCESS_CLIENT_SECRET: "test-secret",
} as const;

const request = new Request("https://example.test/api/wedding-plans/v1/plan", {
  headers: {
    cookie:
      "recipe.session=private; __Secure-wedding-planner.session_token=kept; CF_Authorization=secret",
    authorization: "Bearer other",
  },
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("wedding plan proxy", () => {
  it("keeps owner cookies out of guest voting and derives the source from Pages", async () => {
    const send = vi.fn(async (_req: Request) => new Response("ok"));
    vi.stubGlobal("fetch", send);
    const guestId = crypto.randomUUID();
    const vote = new Request(
      "https://example.test/api/wedding-plans/v1/guest-playlists/party/votes",
      {
        method: "POST",
        headers: {
          cookie: "__Secure-wedding-planner.session_token=private",
          authorization: "Bearer synthetic-invite-token",
          "x-wedding-guest-id": guestId,
          "cf-connecting-ip": "192.0.2.20",
          "x-wedding-source": "spoofed",
        },
      },
    );
    await onRequest({ request: vote, env });
    const headers = send.mock.calls[0]?.[0].headers;
    expect(headers?.has("cookie")).toBe(false);
    expect(headers?.get("authorization")).toBe("Bearer synthetic-invite-token");
    expect(headers?.get("x-wedding-guest-id")).toBe(guestId);
    expect(headers?.get("x-wedding-source")).toBe("192.0.2.20");
  });

  it.each(["playlists/party", "guest-playlists/party"])(
    "rejects query strings on %s before contacting the Worker",
    async (path) => {
      const send = vi.fn();
      vi.stubGlobal("fetch", send);
      const req = new Request(
        `https://example.test/api/wedding-plans/v1/${path}?invite=private`,
      );
      expect((await onRequest({ request: req, env })).status).toBe(400);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([403, 404, 502])(
    "hides edge error pages (%i) during rollout",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        async () =>
          new Response("<html>Access denied</html>", {
            status,
            headers: { "content-type": "text/html" },
          }),
      );
      const result = await onRequest({ request, env });
      expect(result.status).toBe(503);
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(await result.json()).toEqual({
        error: { code: "service_unavailable" },
      });
    },
  );

  it("preserves an authenticated owner's missing-plan response", async () => {
    const body = {
      error: { code: "plan_missing" },
      ownerEmail: "host@example.test",
    };
    vi.stubGlobal("fetch", async () => Response.json(body, { status: 404 }));
    const result = await onRequest({ request, env });
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual(body);
  });

  it("forwards only the wedding cookie and redacts the trace path", async () => {
    const send = vi.fn(async (_req: Request) => new Response("ok"));
    vi.stubGlobal("fetch", send);
    await onRequest({ request, env });
    const forwarded = send.mock.calls[0]?.[0];
    expect(forwarded?.url).toBe(
      "https://weddings.example.test/api/wedding-plans/v1/plan",
    );
    expect(forwarded?.headers.get("cookie")).toBe(
      "__Secure-wedding-planner.session_token=kept",
    );
    expect(forwarded?.headers.has("authorization")).toBe(false);
    expect(
      proxyTraceTarget("/api/wedding-plans/auth/callback/google").path,
    ).toBe("/api/wedding-plans/*");
  });
  it("uses the PR Worker and only Wedding Planner credentials", async () => {
    const send = vi.fn(async (_req: Request) => new Response("ok"));
    vi.stubGlobal("fetch", send);
    const preview = {
      ...env,
      DEPLOYMENT_ENV: "preview",
      CF_PAGES_HOST: "example.test",
      WEDDING_PLANNER_API_PREVIEW_ORIGIN_TEMPLATE:
        "https://weddings-pr-{pr}.example.test",
      CF_ACCESS_CLIENT_ID: "other-id",
      CF_ACCESS_CLIENT_SECRET: "other-secret",
    };
    const req = new Request(
      "https://pr-42.example.test/api/wedding-plans/v1/plan",
    );
    const missing = { ...preview, WEDDING_ACCESS_CLIENT_SECRET: undefined };
    expect((await onRequest({ request: req, env: missing })).status).toBe(503);
    expect(send).not.toHaveBeenCalled();
    await onRequest({ request: req, env: preview });
    const forwarded = send.mock.calls[0]?.[0];
    expect(forwarded?.url).toBe(
      "https://weddings-pr-42.example.test/api/wedding-plans/v1/plan",
    );
    expect(forwarded?.headers.get("cf-access-client-id")).toBe("test-id");
    expect(forwarded?.headers.get("cf-access-client-secret")).toBe(
      "test-secret",
    );
  });
  it("never falls back to production from a preview or an unconfigured origin", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    expect(
      (await onRequest({ request, env: { ...env, DEPLOYMENT_ENV: "preview" } }))
        .status,
    ).toBe(503);
    expect(
      (
        await onRequest({
          request,
          env: { ...env, WEDDING_ACCESS_CLIENT_ID: undefined },
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await onRequest({
          request: new Request("https://example.test/api/wedding-plans/admin"),
          env,
        })
      ).status,
    ).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});
