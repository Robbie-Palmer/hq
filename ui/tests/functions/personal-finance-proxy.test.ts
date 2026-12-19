import { afterEach, describe, expect, it, vi } from "vitest";
import type { PersonalFinanceApiProxyEnv } from "../../../functions/api/auth/routing";
import { onRequest } from "../../../functions/api/finance/[[path]]";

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

  it("forwards cookies and idempotency keys", async () => {
    const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
    globalThis.fetch = fetchMock as typeof fetch;
    const requestContext = context("/api/finance/v1/households");
    requestContext.request = new Request(requestContext.request, {
      headers: {
        cookie: "personal-finance.session_token=test",
        "idempotency-key": "40000000-0000-4000-8000-000000000001",
      },
    });

    await onRequest(requestContext);

    const forwarded = fetchMock.mock.calls[0]?.[0];
    if (!(forwarded instanceof Request)) throw new Error("Expected a Request");
    expect(forwarded.headers.get("cookie")).toContain("personal-finance");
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

  it("routes canonical Pages previews to isolated Finance Workers", async () => {
    const fetchMock = vi.fn(async (_request: Request) => new Response("ok"));
    globalThis.fetch = fetchMock as typeof fetch;
    const response = await onRequest({
      request: new Request(
        "https://pr-42.personal-site-bu5.pages.dev/api/finance/v1/households",
      ),
      env: {
        CF_PAGES_HOST: "personal-site-bu5.pages.dev",
        PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE:
          "https://personal-finance-api-pr-{pr}.example.workers.dev",
      },
    } as Parameters<typeof onRequest>[0]);

    expect(response.status).toBe(200);
    const forwarded = fetchMock.mock.calls[0]?.[0];
    if (!(forwarded instanceof Request)) throw new Error("Expected a Request");
    expect(forwarded.url).toBe(
      "https://personal-finance-api-pr-42.example.workers.dev/api/v1/households",
    );
  });
});
