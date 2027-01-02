import { describe, expect, it } from "vitest";
import { maxPlanBytes, planPath } from "wedding-planner-contracts";
import {
  approvedOwner,
  discardProviderTokens,
  isSyntheticPreview,
} from "../src/auth";
import { createRuntime } from "../src/runtime";

const env = {
  BETTER_AUTH_SECRET: "test-only",
  BETTER_AUTH_URL: "https://pr-10.site.example.test",
  CF_PAGES_HOST: "site.example.test",
  DEPLOYMENT_ENV: "production",
  WEDDING_ALLOWED_EMAILS: '["Owner@example.test"]',
};

describe("wedding sign-in policy", () => {
  it("clears provider credentials without changing the account identity", async () => {
    expect((await discardProviderTokens()).data).toEqual({
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    });
  });
  it("requires a verified account on the current allowlist", () => {
    expect(approvedOwner(env, "owner@example.test", true)).toBe(true);
    expect(approvedOwner(env, "owner@example.test", false)).toBe(false);
    expect(approvedOwner(env, "another@example.test", true)).toBe(false);
    for (const list of [undefined, "broken", "{}", "[]"]) {
      expect(
        approvedOwner(
          { ...env, WEDDING_ALLOWED_EMAILS: list },
          "owner@example.test",
          true,
        ),
      ).toBe(false);
    }
  });
  it("enables test passwords only for the canonical HTTPS PR origin in preview", () => {
    expect(isSyntheticPreview(env)).toBe(false);
    const preview = { ...env, DEPLOYMENT_ENV: "preview" };
    expect(isSyntheticPreview(preview)).toBe(true);
    for (const origin of [
      "https://site.example.test",
      "https://hash.site.example.test",
      "https://pr-10.site.example.test.other.test",
      "http://pr-10.site.example.test",
      "https://pr-10.site.example.test:8080",
    ])
      expect(isSyntheticPreview({ ...preview, BETTER_AUTH_URL: origin })).toBe(
        false,
      );
  });
  it("returns private, generic failures with no database binding", async () => {
    const app = createRuntime();
    const unavailable = await app.request(planPath, {}, env);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("cache-control")).toContain("no-store");
    expect(await unavailable.json()).toEqual({
      error: { code: "service_unavailable" },
    });
    const tooBig = await app.request(
      planPath,
      { method: "POST", body: "a".repeat(maxPlanBytes + 1) },
      env,
    );
    expect(tooBig.status).toBe(413);
  });
});
