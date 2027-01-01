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
