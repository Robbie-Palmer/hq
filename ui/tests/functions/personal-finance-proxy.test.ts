import * as observability from "observability";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest as middleware } from "../../../functions/_middleware";
import type { PersonalFinanceApiProxyEnv } from "../../../functions/api/auth/routing";
import { onRequest } from "../../../functions/api/finance/[[path]]";
import { onRequest as standalone } from "../../personal-finance-app/functions/api/[[path]]";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function context(
  path: string,
  env: PersonalFinanceApiProxyEnv = {
    PERSONAL_FINANCE_API_URL: "https://personal-finance-api.example.test",
  },
) {
  return {
    request: new Request(`https://robbiepalmer.me${path}`),
    env,
  } as Parameters<typeof onRequest>[0];
}

describe("Personal Finance API proxy", () => {
  it.each([
    ["auth", "/api/finance/auth/get-session", "/api/finance/auth/get-session"],
    ["v1", "/api/finance/v1/households", "/api/v1/households"],
  ])(
    "routes %s requests to the Finance Worker",
    async (_name, source, target) => {
      const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
      globalThis.fetch = fetchMock as typeof fetch;

      const response = await onRequest(context(source));

      expect(response.status).toBe(200);
      const forwarded = fetchMock.mock.calls[0]?.[0];
      expect(forwarded).toBeInstanceOf(Request);
      if (!(forwarded instanceof Request))
        throw new Error("Expected a Request");
      expect(forwarded.url).toBe(
        `https://personal-finance-api.example.test${target}`,
      );
    },
  );

  it("keeps household and account identifiers out of both Pages spans and proxy logs", async () => {
    const server = vi.spyOn(observability, "withPostHogRequest");
    const client = vi.spyOn(observability, "withPostHogSpan");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    globalThis.fetch = vi.fn(async () => new Response("ok")) as typeof fetch;
    const ctx = context(
      "/api/finance/v1/households/private-id/accounts/private-name/history",
    );
    const response = await middleware({
      ...ctx,
      env: { ...ctx.env, ASSETS: { fetch: globalThis.fetch } },
      next: async () => onRequest(ctx),
    });
    expect(response.status).toBe(200);
    for (const options of [
      server.mock.calls[0]?.[0],
      client.mock.calls[0]?.[0],
    ]) {
      expect(options?.serviceName).toBe("recipe-pages");
      expect(options?.attributes?.["url.path"]).toBe("/api/finance/*");
      expect(options?.spanName).not.toContain("private");
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });

  it("bounds the actual Finance body before forwarding it, even without a size header", async () => {
    const fetchMock = vi.fn(
      async (request: Request) =>
        new Response(String((await request.arrayBuffer()).byteLength)),
    );
    globalThis.fetch = fetchMock as typeof fetch;
    const submit = (extra: number) => {
      const ctx = context("/api/finance/v1/households/example/planning");
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(4 * 1024 * 1024));
          if (extra) controller.enqueue(new Uint8Array(extra));
          controller.close();
        },
      });
      ctx.request = new Request(ctx.request.url, {
        method: "PUT",
        body,
        duplex: "half",
      } as RequestInit);
      return onRequest(ctx);
    };
    const oversized = await submit(1);
    expect(oversized.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await (await submit(0)).text()).toBe("4194304");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("forwards cookies and idempotency keys", async () => {
    const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
    globalThis.fetch = fetchMock as typeof fetch;
    const requestContext = context("/api/finance/v1/households");
    requestContext.request = new Request(requestContext.request, {
      headers: {
        cookie: "personal-finance.session_token=test",
        "x-finance-demo": "selected-demo",
        "x-finance-source": "untrusted",
        "cf-connecting-ip": "192.0.2.15",
        "idempotency-key": "40000000-0000-4000-8000-000000000001",
      },
    });

    await onRequest(requestContext);

    const forwarded = fetchMock.mock.calls[0]?.[0];
    if (!(forwarded instanceof Request)) throw new Error("Expected a Request");
    expect(forwarded.headers.get("cookie")).toContain("personal-finance");
    expect(forwarded.headers.get("x-finance-demo")).toBe("selected-demo");
    expect(forwarded.headers.get("x-finance-source")).toBe("192.0.2.15");
    expect(forwarded.headers.get("idempotency-key")).toBe(
      "40000000-0000-4000-8000-000000000001",
    );
  });

  it("authenticates the server-side hop with the Access service token", async () => {
    const fetchMock = vi.fn(async (_request: Request) => {
      const headers = new Headers();
      headers.append(
        "set-cookie",
        "__Secure-personal-finance.state=state; Path=/; Secure; HttpOnly",
      );
      headers.append(
        "set-cookie",
        "CF_Authorization=upstream-access-token; Path=/; Secure; HttpOnly",
      );
      return new Response("ok", { headers });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const response = await onRequest(
      context("/api/finance/auth/capabilities", {
        DEPLOYMENT_ENV: "production",
        PERSONAL_FINANCE_API_URL: "https://personal-finance-api.example.test",
        CF_ACCESS_CLIENT_ID: "pages-proxy-client",
        CF_ACCESS_CLIENT_SECRET: "pages-proxy-secret",
      }),
    );

    const forwarded = fetchMock.mock.calls[0]?.[0];
    if (!(forwarded instanceof Request)) throw new Error("Expected a Request");
    expect(forwarded.headers.get("CF-Access-Client-Id")).toBe(
      "pages-proxy-client",
    );
    expect(forwarded.headers.get("CF-Access-Client-Secret")).toBe(
      "pages-proxy-secret",
    );
    expect(response.headers.getSetCookie()).toEqual([
      "__Secure-personal-finance.state=state; Path=/; Secure; HttpOnly",
    ]);
  });

  it.each([
    [{}, "Personal Finance API URL is not configured"],
    [
      { PERSONAL_FINANCE_API_URL: "broken" },
      "Invalid Personal Finance API URL",
    ],
    [
      { PERSONAL_FINANCE_API_URL: "http://finance.example.test" },
      "Personal Finance API URL must use HTTPS",
    ],
    [
      {
        PERSONAL_FINANCE_API_URL: "https://personal-finance-api.example.test",
        CF_ACCESS_CLIENT_ID: "pages-proxy-client",
      },
      "Personal Finance upstream authentication is incomplete",
    ],
  ] as const)(
    "rejects invalid Finance configuration %j before forwarding",
    async (env, error) => {
      globalThis.fetch = vi.fn();
      const response = await onRequest(
        context("/api/finance/auth/capabilities", env),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );

  it("rejects unknown Finance paths", async () => {
    const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
    globalThis.fetch = fetchMock as typeof fetch;

    const response = await onRequest(context("/api/finance/admin"));

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["production", "preview"])(
    "requires upstream credentials in %s",
    async (deployment) => {
      globalThis.fetch = vi.fn();
      const response = await onRequest(
        context("/api/finance/v1/households", {
          DEPLOYMENT_ENV: deployment,
          PERSONAL_FINANCE_API_URL: "https://production.example.test",
        }),
      );
      expect(response.status).toBe(503);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );

  it("never falls back to production with preview credentials", async () => {
    globalThis.fetch = vi.fn();
    const response = await onRequest(
      context("/api/finance/v1/households", {
        DEPLOYMENT_ENV: "preview",
        PERSONAL_FINANCE_API_URL: "https://production.example.test",
        CF_ACCESS_CLIENT_ID: "preview-id",
        CF_ACCESS_CLIENT_SECRET: "preview-secret",
      }),
    );
    expect(response.status).toBe(503);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("routes canonical Pages previews to isolated Finance Workers", async () => {
    const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
    globalThis.fetch = fetchMock as typeof fetch;
    const response = await onRequest({
      request: new Request(
        "https://pr-42.personal-site-bu5.pages.dev/api/finance/v1/households",
      ),
      env: {
        DEPLOYMENT_ENV: "preview",
        CF_ACCESS_CLIENT_ID: "preview-id",
        CF_ACCESS_CLIENT_SECRET: "preview-secret",
        CF_PAGES_HOST: "personal-site-bu5.pages.dev",
        PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE:
          "https://personal-finance-api-pr-{pr}.example.workers.dev",
      },
    } as Parameters<typeof onRequest>[0]);

    expect(response.status).toBe(200);
    const forwarded = fetchMock.mock.calls[0]?.[0];
    if (!(forwarded instanceof Request)) throw new Error("Expected a Request");
    expect(forwarded.headers.get("CF-Access-Client-Id")).toBe("preview-id");
    expect(forwarded.headers.get("CF-Access-Client-Secret")).toBe(
      "preview-secret",
    );
    expect(forwarded.url).toBe(
      "https://personal-finance-api-pr-42.example.workers.dev/api/v1/households",
    );
  });
});

describe("The Long Sum production proxy", () => {
  const env = {
    DEPLOYMENT_ENV: "production",
    PERSONAL_FINANCE_API_URL: "https://worker.example.test",
    CF_ACCESS_CLIENT_ID: "test-id",
    CF_ACCESS_CLIENT_SECRET: "test-secret",
  } as const;

  it.each([
    "/api/auth/callback/google?code=test",
    "/api/v1/households/private-id/projection",
  ])("preserves %s while redacting the trace", async (path) => {
    const server = vi.spyOn(observability, "withPostHogRequest");
    const client = vi.spyOn(observability, "withPostHogSpan");
    const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
    globalThis.fetch = fetchMock as typeof fetch;
    const response = await standalone({
      request: new Request(`https://thelongsum.com${path}`),
      env,
    });
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0].url).toBe(
      `https://worker.example.test${path}`,
    );
    for (const options of [
      server.mock.calls[0]?.[0],
      client.mock.calls[0]?.[0],
    ]) {
      expect(options?.serviceName).toBe("personal-finance-pages");
      expect(options?.attributes?.["url.path"]).toBe("/api/finance/*");
      expect(options?.spanName).not.toContain("private-id");
      expect(options?.spanName).not.toContain("code=");
    }
  });

  it("records a proxy configuration failure on the standalone request", async () => {
    const server = vi.spyOn(observability, "withPostHogRequest");
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const response = await standalone({
      request: new Request(
        "https://thelongsum.com/api/v1/households/private-id",
        {
          headers: {
            "x-posthog-distinct-id": "private-id",
            "x-posthog-session-id": "private-session",
          },
        },
      ),
      env: { ...env, CF_ACCESS_CLIENT_SECRET: undefined },
    });

    expect(response.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(server).toHaveBeenCalledOnce();
    expect(server.mock.calls[0]?.[0].attributes).toEqual({
      "url.path": "/api/finance/*",
      posthogDistinctId: undefined,
      sessionId: undefined,
    });
  });

  it.each([
    "https://thelongsum.com/api/finance/auth/get-session",
    "https://thelongsum.com/api/recipes",
    "https://thelongsum.com/api/canary/household",
    "https://other.test/api/auth/get-session",
  ])("rejects %s before forwarding", async (url) => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    expect((await standalone({ request: new Request(url), env })).status).toBe(
      404,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
