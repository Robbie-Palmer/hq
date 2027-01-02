import { describe, expect, it, vi } from "vitest";
import contract from "../openapi.json";
import {
  createAuth,
  financeAuthMethods,
  isFinancePreviewAuthEnabled,
} from "../src/auth";
import { AuthorizationDeniedError, requireAuthorization } from "../src/authorization";
import {
  authorizeProjectRequest,
  createRuntimeApp,
} from "../src/runtime";

describe("authenticated Worker runtime", () => {
  it("publishes health in the runtime and generated contract", async () => {
    const app = createRuntimeApp();
    const response = await app.request("/health");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
    expect(app.getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "Test", version: "1" },
    }).paths).toHaveProperty("/health");
  });

  it("documents session cookies on every v1 operation and reserves bearer tokens for the preview canary", () => {
    expect(contract.components.securitySchemes.sessionCookie).toMatchObject({ type: "apiKey", in: "cookie" });
    for (const [path, methods] of Object.entries(contract.paths)) {
      if (path === "/health") continue;
      const expected = path === "/api/canary/household"
        ? [{ sessionCookie: [] }, { bearerAuth: [] }]
        : [{ sessionCookie: [] }];
      for (const operation of Object.values(methods)) {
        expect(operation, path).toMatchObject({ security: expected });
        if (path.startsWith("/api/v1/")) {
          expect(operation.responses, path).toHaveProperty("401");
          expect(operation.responses, path).toHaveProperty("403");
        }
      }
    }
  });

  it("requires the JSON request body on v1 commands", () => {
    for (const [path, methods] of Object.entries(contract.paths)) {
      if (!path.startsWith("/api/v1/")) continue;
      for (const operation of Object.values(methods)) {
        if ("requestBody" in operation) expect(operation.requestBody, path).toMatchObject({ required: true });
      }
    }
  });

  it("closes the database client if authentication setup fails", async () => {
    const closeDatabase = vi.fn(async () => undefined);
    const app = createRuntimeApp({
      closeDatabase,
      connectDatabase: () => ({ client: {} as never, db: {} as never }),
      createAuth: () => { throw new Error("initialisation failed"); },
    });
    expect((await app.request("/api/v1/households")).status).toBe(500);
    expect(closeDatabase).toHaveBeenCalledOnce();
  });

  it("keeps authorization separate from authentication", async () => {
    const request = {
      action: "household.read",
      resource: {
        type: "household",
        id: "household:test",
        ownerUserId: "user:test",
        syntheticOnly: true,
      },
    };
    const session = {
      session: {},
      user: { id: "user:test" },
    } as never;

    const denied = requireAuthorization(() => ({
      allowed: false,
      reason: "policy-deny",
      diagnostics: [],
    }), session, request);
    await expect(denied).rejects.toBeInstanceOf(AuthorizationDeniedError);
    await expect(denied).rejects.toMatchObject({ request });
    await expect(
      requireAuthorization(() => ({
        allowed: true,
        determiningPolicies: ["test-policy"],
      }), session, request),
    ).resolves.toBeUndefined();
  });

  it("wires sessions and the project authorization policy into API routes", async () => {
    const closeDatabase = vi.fn(async () => undefined);
    const session = {
      session: {},
      user: { id: "user:test", email: "owner@example.test", emailVerified: true },
    } as never;
    const auth = {
      api: { getSession: vi.fn(async () => session) },
      handler: vi.fn(async () => new Response("auth")),
    } as never;
    const app = createRuntimeApp({
      authorizationPolicy: () => ({
        allowed: true,
        determiningPolicies: ["test-policy"],
      }),
      closeDatabase,
      connectDatabase: () => ({ client: {} as never, db: {} as never }),
      createAuth: () => auth,
      registerRoutes: (runtime) => {
        runtime.get("/api/resources/:id", async (context) => {
          const id = context.req.param("id");
          await authorizeProjectRequest(context, {
            action: "household.read",
            resource: {
              type: "household",
              id: `household:${id}`,
              ownerUserId: "user:test",
              syntheticOnly: true,
            },
          });
          return context.json({ id });
        });
      },
    });

    const response = await app.request("/api/resources/test", {}, {} as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ id: "test" });
    const authResponse = await app.request(
      "/api/finance/auth/session",
      {},
      { BETTER_AUTH_URL: "https://robbiepalmer.me" } as never,
    );
    await expect(authResponse.text()).resolves.toBe("auth");
    expect(closeDatabase).toHaveBeenCalledTimes(2);

    const production = (emails?: string) => app.request("/api/resources/test", {}, {
      DEPLOYMENT_ENV: "production", FINANCE_ALLOWED_EMAILS: emails,
    } as never);
    expect((await production()).status).toBe(403);
    expect((await production("invalid")).status).toBe(403);
    expect((await production('["other@example.test"]')).status).toBe(403);
    expect((await production('["OWNER@example.test"]')).status).toBe(200);
  });

  it("builds Better Auth from provider and session bindings", () => {
    const auth = createAuth({} as never, {
      BETTER_AUTH_SECRET: "test-only-better-auth-secret-00000000",
      BETTER_AUTH_URL: "https://app.example.test",
      FINANCE_ALLOWED_EMAILS: JSON.stringify(["owner@example.test"]),
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
    });

    expect(auth.api).toHaveProperty("getSession");
    const google = auth.options.socialProviders?.google;
    if (!google || typeof google === "function" || !google.mapProfileToUser) {
      throw new Error("Missing Google admission check");
    }
    const check = (email: string, verified: boolean) =>
      google.mapProfileToUser?.({ email, email_verified: verified } as never);
    expect(check("OWNER@example.test", true)).toEqual({});
    expect(() => check("owner@example.test", false)).toThrow("Finance access denied");
    expect(() => check("other@example.test", true)).toThrow("Finance access denied");
  });

  it("enables deterministic password auth only on isolated previews", () => {
    const bindings = {
      BETTER_AUTH_SECRET: "test-only-better-auth-secret-00000000",
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
    };
    expect(isFinancePreviewAuthEnabled({
      ...bindings,
      BETTER_AUTH_URL: "https://pr-42.personal-site.example.test",
      CF_PAGES_HOST: "personal-site.example.test",
      DEPLOYMENT_ENV: "preview",
    })).toBe(true);
    expect(isFinancePreviewAuthEnabled({
      ...bindings,
      BETTER_AUTH_URL: "https://personal-finance-api.robbiepalmer95.workers.dev",
      DEPLOYMENT_ENV: "production",
    })).toBe(false);
    expect(isFinancePreviewAuthEnabled({
      ...bindings,
      BETTER_AUTH_URL: "https://pr-42.attacker.example.test",
      CF_PAGES_HOST: "personal-site.example.test",
      DEPLOYMENT_ENV: "preview",
    })).toBe(false);
  });

  it.each([
    ["pr-42.personal-site.example.test", "Personal-Site.Example.Test", true],
    ["pr-42.personal-site.example.test", "personal-site.example.*", false],
    ["pr-42.extra.personal-site.example.test", "personal-site.example.test", false],
    ["pr-0.personal-site.example.test", "personal-site.example.test", false],
  ] as const)("checks the PR label and literal Pages host for %s against %s", (host, pagesHost, allowed) => {
    expect(isFinancePreviewAuthEnabled({
      BETTER_AUTH_SECRET: "test-only-better-auth-secret-00000000",
      BETTER_AUTH_URL: `https://${host}`,
      CF_PAGES_HOST: pagesHost,
      DEPLOYMENT_ENV: "preview",
    })).toBe(allowed);
  });

  it("does not require or configure Google credentials for previews", () => {
    const auth = createAuth({} as never, {
      BETTER_AUTH_SECRET: "test-only-better-auth-secret-00000000",
      BETTER_AUTH_URL: "https://pr-42.personal-site.example.test",
      CF_PAGES_HOST: "personal-site.example.test",
      DEPLOYMENT_ENV: "preview",
    });

    expect(auth.api).toHaveProperty("signUpEmail");
  });

  it("requires Google credentials outside isolated previews", () => {
    expect(() => createAuth({} as never, {
      BETTER_AUTH_SECRET: "test-only-better-auth-secret-00000000",
      BETTER_AUTH_URL: "https://robbiepalmer.me",
      DEPLOYMENT_ENV: "production",
    })).toThrow("Google OAuth credentials are required in production");
  });

  it("publishes only the sign-in method allowed by the deployment", async () => {
    expect(financeAuthMethods({
      BETTER_AUTH_SECRET: "test-only-better-auth-secret-00000000",
      BETTER_AUTH_URL: "https://pr-42.personal-site.example.test",
      CF_PAGES_HOST: "personal-site.example.test",
      DEPLOYMENT_ENV: "preview",
    })).toEqual(["password"]);

    const app = createRuntimeApp();
    const response = await app.request(
      "/api/finance/auth/capabilities",
      {},
      { DEPLOYMENT_ENV: "production", BETTER_AUTH_URL: "https://robbiepalmer.me" } as never,
    );
    await expect(response.json()).resolves.toEqual({ methods: ["google"] });
  });
});
