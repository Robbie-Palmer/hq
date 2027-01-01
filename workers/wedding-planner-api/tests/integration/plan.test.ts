import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authPath, planPath, snapshotSchema } from "wedding-planner-contracts";
import { request, signUp } from "./session";
import { createRuntime } from "../../src/runtime";

const plan = {
  version: 2,
  hosts: ["Alex"],
  guests: [{ id: "a", name: "Alex", private_notes: ["Private speech"] }],
  seating: { top_table_capacity: 2, table_capacities: [4] },
};

describe("private wedding plans", () => {
  it("isolates two durable sessions and rejects stale writes and revoked cookies", async () => {
    expect((await request()).status).toBe(401);
    const { cookie: a, ownerEmail: emailA } = await signUp();
    const { cookie: b, ownerEmail: emailB } = await signUp();
    expect(
      (await request(b, "POST", { plan, expectedEmail: emailA })).status,
    ).toBe(403);
    const created = await request(a, "POST", { plan, expectedEmail: emailA });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toContain("no-store");
    const { id, revision } = snapshotSchema.parse(await created.json());
    expect(revision).toBe(1);
    expect(
      (await request(a, "POST", { plan, expectedEmail: emailA })).status,
    ).toBe(409);
    expect((await request(b)).status).toBe(404);
    const update = {
      plan: { ...plan, hosts: ["Taylor"] },
      id,
      expectedRevision: revision,
    };
    expect((await request(b, "PUT", update)).status).toBe(404);
    expect(
      (await request(b, "POST", { plan, expectedEmail: emailB })).status,
    ).toBe(201);
    expect((await request(b, "PUT", update)).status).toBe(409);
    const writes = await Promise.all([
      request(a, "PUT", update),
      request(a, "PUT", update),
    ]);
    expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await (await request(a)).json()).toMatchObject({
      revision: 2,
      plan: update.plan,
    });
    expect(await (await request(b)).json()).toMatchObject({
      revision: 1,
      plan,
    });
    expect((await request(a, "POST", {}, `${authPath}/sign-out`)).status).toBe(
      200,
    );
    expect((await request(a)).status).toBe(401);
  });

  it("rejects cross-origin writes, forged identity, invalid references and incomplete seating", async () => {
    const { cookie, ownerEmail } = await signUp();
    expect(
      (await request(cookie, "POST", { plan }, planPath, "https://other.test"))
        .status,
    ).toBe(403);
    for (const body of [
      { plan, ownerId: "forged" },
      { plan: { ...plan, role: "couple" } },
      {
        plan: {
          ...plan,
          seating: { ...plan.seating, top_table_guest_ids: ["missing"] },
        },
      },
      {
        plan: {
          ...plan,
          seating: {
            ...plan.seating,
            saved_plans: [
              {
                id: "a",
                name: "Alt",
                created_at: "2026-01-01T00:00:00Z",
                allocation: {
                  status: "optimal",
                  tables: [{}],
                  explanations: [],
                  unsatisfied_preferences: [],
                },
              },
            ],
          },
        },
      },
    ]) {
      const response = await request(cookie, "POST", {
        ...body,
        expectedEmail: ownerEmail,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code: "invalid_request" },
      });
    }
    expect((await request(cookie)).status).toBe(404);
  });
});

describe("production authentication", () => {
  it("starts OAuth on the site origin and disables preview registration", async () => {
    const origin = "https://site.example.test";
    const runtime = createRuntime();
    const post = (path: string, body: object) =>
      runtime.request(
        new URL(authPath + path, origin),
        {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            "cf-connecting-ip": "192.0.2.100",
          },
          body: JSON.stringify(body),
        },
        {
          HYPERDRIVE: env.HYPERDRIVE,
          DEPLOYMENT_ENV: "production",
          BETTER_AUTH_URL: origin,
          BETTER_AUTH_SECRET: "synthetic-secret-for-the-oauth-redirect-test",
          GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
          GOOGLE_CLIENT_SECRET: "synthetic",
          WEDDING_ALLOWED_EMAILS: '["owner@example.test"]',
        },
      );
    const denied = await post("/sign-up/email", {
      name: "Test",
      email: "owner@example.test",
      password: "not-a-real-password",
    });
    expect([400, 403, 404]).toContain(denied.status);
    expect(denied.headers.get("set-cookie")).toBeNull();
    const login = await post("/sign-in/social", {
      provider: "google",
      callbackURL: `${origin}/wedding-planner/exports`,
      disableRedirect: true,
    });
    expect(login.status).toBe(200);
    const data = await login.json<{ url: string }>();
    const redirect = new URL(data.url);
    expect(redirect.origin).toBe("https://accounts.google.com");
    expect(redirect.searchParams.get("redirect_uri")).toBe(
      `${origin}${authPath}/callback/google`,
    );
  });
});
