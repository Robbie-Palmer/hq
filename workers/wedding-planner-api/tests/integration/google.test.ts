import { env } from "cloudflare:workers";
import { signJWT } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authPath,
  planPath,
  playlistsPath,
  snapshotSchema,
} from "wedding-planner-contracts";
import {
  createCollaborativePlaylist,
  playlistSharingSchema,
} from "wedding-planner-domain";
import { createWeddingPlannerDb } from "wedding-planner-data";
import { account } from "wedding-planner-data/schema";
import { createRuntime } from "../../src/runtime";
import contract from "../../openapi.json";

const origin = "https://site.example.test";
const worker = "https://worker.example.test";
const readinessPage = origin + "/wedding-planner/readiness";
const owner = "owner@example.test";
const runtime = createRuntime();
const settings = {
  DEPLOYMENT_ENV: "production",
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: "synthetic-secret-for-the-oauth-redirect-test",
  GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "synthetic",
  WEDDING_ALLOWED_EMAILS: JSON.stringify([owner]),
};

function send(
  path: string,
  cookie = "",
  body?: object,
  config = settings,
  method = body ? "POST" : "GET",
  bearer = "",
) {
  return runtime.request(
    new URL(path, worker),
    {
      method,
      headers: {
        cookie,
        ...(bearer ? { authorization: "Bearer " + bearer } : {}),
        "cf-connecting-ip": "192.0.2.100",
        ...(body ? { origin, "content-type": "application/json" } : {}),
      },
      body: JSON.stringify(body),
    },
    { ...config, HYPERDRIVE: env.HYPERDRIVE },
  );
}

async function startLogin() {
  const response = await send(authPath + "/sign-in/social", "", {
    provider: "google",
    callbackURL: readinessPage,
    disableRedirect: true,
  });
  expect(response.status).toBe(200);
  const redirect = new URL((await response.json<{ url: string }>()).url);
  expect(redirect.origin).toBe("https://accounts.google.com");
  expect(redirect.searchParams.get("prompt")).toBe("select_account");
  expect(redirect.searchParams.get("redirect_uri")).toBe(
    origin + authPath + "/callback/google",
  );
  const state = redirect.searchParams.get("state");
  if (!state) throw new Error("Missing OAuth state");
  const cookies = response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  expect(cookies).toContain("__Secure-wedding-planner.");
  return {
    cookies,
    callback:
      authPath +
      "/callback/google?" +
      new URLSearchParams({ state, code: "test-code" }),
  };
}

// Simulate the token endpoint only. Better Auth handles the real state cookie,
// provider mapping, account creation and session against disposable PostgreSQL.
async function google(email: string, verified = true) {
  const idToken = await signJWT(
    {
      sub: "synthetic-" + email,
      name: "Test owner",
      email,
      email_verified: verified,
      aud: settings.GOOGLE_CLIENT_ID,
      iss: "https://accounts.google.com",
    },
    "synthetic-only-provider-fixture",
  );
  const exchange = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (
        request.url !== "https://oauth2.googleapis.com/token" ||
        request.method !== "POST"
      )
        throw new Error("Unexpected outbound request");
      const body = new URLSearchParams(await request.text());
      expect(body.get("code")).toBe("test-code");
      expect(body.get("redirect_uri")).toBe(
        origin + authPath + "/callback/google",
      );
      expect(body.get("code_verifier")).toBeTruthy();
      return Response.json({
        id_token: idToken,
        access_token: "synthetic-access",
        refresh_token: "synthetic-refresh",
        token_type: "Bearer",
        expires_in: 3600,
      });
    },
  );
  vi.stubGlobal("fetch", exchange);
  return exchange;
}

function sessionHeader(response: Response) {
  return response.headers
    .getSetCookie()
    .find((c) =>
      c.startsWith(
        contract.components.securitySchemes.sessionCookie.name + "=",
      ),
    );
}

async function expectNoProviderTokens() {
  const { db, client } = createWeddingPlannerDb(
    env.HYPERDRIVE.connectionString,
  );
  try {
    const rows = await db
      .select({
        access: account.accessToken,
        refresh: account.refreshToken,
        id: account.idToken,
        accessExpiry: account.accessTokenExpiresAt,
        refreshExpiry: account.refreshTokenExpiresAt,
      })
      .from(account)
      .where(eq(account.accountId, "synthetic-" + owner));
    expect(rows).toHaveLength(1);
    expect(
      rows
        .flatMap((row) => Object.values(row))
        .every((value) => value === null),
    ).toBe(true);
  } finally {
    await client.end();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("production authentication", () => {
  it("disables preview registration", async () => {
    const denied = await send(authPath + "/sign-up/email", "", {
      name: "Test",
      email: owner,
      password: "not-a-real-password",
    });
    expect([400, 403, 404]).toContain(denied.status);
    expect(denied.headers.get("set-cookie")).toBeNull();
  });

  it("checks access on each request and revokes the session at logout", async () => {
    const exchange = await google(owner);
    const { cookies, callback } = await startLogin();
    const response = await send(callback, cookies);
    expect(exchange).toHaveBeenCalledOnce();
    expect(response.headers.get("location")).toBe(
      readinessPage + "?signIn=complete",
    );
    const header = sessionHeader(response);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/Secure;/i);
    const cookie = header?.split(";")[0];
    await expectNoProviderTokens();
    const initial = await send(planPath, cookie);
    expect(initial.status).toBe(404);
    expect(await initial.json()).toMatchObject({ ownerEmail: owner });
    expect(
      (
        await send(planPath, cookie, undefined, {
          ...settings,
          WEDDING_ALLOWED_EMAILS: "[]",
        })
      ).status,
    ).toBe(403);
    expect((await send(authPath + "/sign-out", cookie, {})).status).toBe(200);
    expect((await send(planPath, cookie)).status).toBe(401);
    const repeat = await startLogin();
    const next = await send(repeat.callback, repeat.cookies);
    expect(sessionHeader(next)).toBeTruthy();
    expect(exchange).toHaveBeenCalledTimes(2);
    await expectNoProviderTokens();
  });

  it("drops provider details when the owner cancels", async () => {
    const exchange = await google(owner);
    const { cookies, callback } = await startLogin();
    const url = new URL(callback, worker);
    url.searchParams.delete("code");
    url.searchParams.set("error", "access_denied");
    url.searchParams.set("error_description", "private");
    const response = await send(url.pathname + url.search, cookies);
    expect(exchange).not.toHaveBeenCalled();
    expect(sessionHeader(response)).toBeUndefined();
    expect(response.headers.get("location")).toBe(
      readinessPage + "?signIn=retry",
    );
  });

  it.each([
    ["outsider@example.test", true],
    [owner, false],
  ] as const)("denies %s (verified %s)", async (email, verified) => {
    const exchange = await google(email, verified);
    const { cookies, callback } = await startLogin();
    const response = await send(callback, cookies);
    expect(exchange).toHaveBeenCalledOnce();
    expect(sessionHeader(response)).toBeUndefined();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      readinessPage + "?signIn=denied",
    );
  });

  it("requires the state cookie before contacting the provider", async () => {
    const exchange = await google(owner);
    const { callback } = await startLogin();
    const response = await send(callback);
    expect(exchange).not.toHaveBeenCalled();
    expect(sessionHeader(response)).toBeUndefined();
    expect(response.headers.get("location")).toBe(
      readinessPage + "?signIn=retry",
    );
  });
});

it("shares a plan and moderation across two Google sessions while enforcing revocation and revisions", async () => {
  const primary = "river@example.test";
  const partner = "ash@example.test";
  const other = "third@example.test";
  const config = {
    ...settings,
    WEDDING_ALLOWED_EMAILS: JSON.stringify([other, partner, primary]),
    WEDDING_SHARED_PLAN: JSON.stringify({ owner: primary, partner }),
  };
  async function login(email: string) {
    await google(email);
    const { cookies, callback } = await startLogin();
    const cookie = sessionHeader(
      await send(callback, cookies, undefined, config),
    )?.split(";")[0];
    if (!cookie) throw new Error("Expected a session");
    return cookie;
  }

  const b = await login(partner);
  const pending = await send(planPath, b, undefined, config);
  expect(pending.status).toBe(403);
  expect(pending.headers.get("X-Wedding-Plan-Access")).toBe("owner-pending");
  const a = await login(primary);
  const c = await login(other);
  const plan = {
    version: 2,
    hosts: ["River", "Ash"],
    guests: [],
    seating: { top_table_capacity: 2, table_capacities: [4] },
  };
  expect(
    (await send(planPath, b, { plan, expectedEmail: primary }, config)).status,
  ).toBe(403);
  const created = await send(
    planPath,
    b,
    { plan, expectedEmail: partner },
    config,
  );
  expect(created.status).toBe(201);
  const { id, revision } = snapshotSchema.parse(await created.json());
  const shared = await send(planPath, a, undefined, config);
  expect(shared.headers.get("X-Wedding-Plan-Access")).toBe("shared");
  expect(await shared.json()).toMatchObject({ id, revision });
  const edit = {
    id,
    expectedRevision: revision,
    plan: { ...plan, hosts: ["River", "Ashley"] },
  };
  expect((await send(planPath, a, edit, config, "PUT")).status).toBe(200);
  expect((await send(planPath, b, edit, config, "PUT")).status).toBe(409);
  expect(
    await (await send(planPath, b, undefined, config)).json(),
  ).toMatchObject({ revision: 2, plan: edit.plan });
  expect((await send(planPath, c, undefined, config)).status).toBe(404);
  expect((await send(planPath, c, edit, config, "PUT")).status).toBe(404);
  const playlist = await send(
    playlistsPath,
    b,
    createCollaborativePlaylist("Reception"),
    config,
  );
  const link = playlistSharingSchema.parse(await playlist.json());
  const moderation = (cookie: string) =>
    send(
      playlistsPath + "/" + link.id,
      cookie,
      undefined,
      config,
      "GET",
      link.admin_token,
    );
  expect((await moderation(a)).status).toBe(200);
  expect((await moderation(c)).status).toBe(403);
  const revoked = {
    ...config,
    WEDDING_ALLOWED_EMAILS: JSON.stringify([primary]),
  };
  expect((await send(planPath, b, undefined, revoked)).status).toBe(403);
  expect((await send(planPath, a, undefined, revoked)).status).toBe(200);
});
