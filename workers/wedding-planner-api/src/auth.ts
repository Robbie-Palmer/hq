import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { authPath } from "wedding-planner-contracts";
import type { WeddingPlannerDb } from "wedding-planner-data";
import * as schema from "wedding-planner-data/schema";

export interface AuthEnv {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  DEPLOYMENT_ENV: string;
  CF_PAGES_HOST?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  WEDDING_ALLOWED_EMAILS?: string;
  WEDDING_SHARED_PLAN?: string;
}

export function isSyntheticPreview(env: AuthEnv) {
  if (env.DEPLOYMENT_ENV !== "preview" || !env.CF_PAGES_HOST) return false;
  const url = new URL(env.BETTER_AUTH_URL);
  const [alias, ...host] = url.hostname.split(".");
  return (
    url.protocol === "https:" &&
    !url.port &&
    /^pr-[1-9]\d*$/.test(alias ?? "") &&
    host.join(".") === env.CF_PAGES_HOST.toLowerCase()
  );
}

export function approvedOwner(env: AuthEnv, email: string, verified: boolean) {
  if (verified !== true || !email || !env.WEDDING_ALLOWED_EMAILS) return false;
  try {
    const approved: unknown = JSON.parse(env.WEDDING_ALLOWED_EMAILS);
    return (
      Array.isArray(approved) &&
      approved.some(
        (value) =>
          typeof value === "string" &&
          value.toLowerCase() === email.toLowerCase(),
      )
    );
  } catch {
    return false;
  }
}

// A Google identity is sufficient. No planner operation calls Google on
// the owner's behalf. Better Auth merges hook data, so clear each field.
export function discardProviderTokens() {
  return Promise.resolve({
    data: {
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    },
  });
}

export function createAuth(db: WeddingPlannerDb, env: AuthEnv) {
  const url = new URL(env.BETTER_AUTH_URL);
  const preview = isSyntheticPreview(env);
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  if (
    url.protocol !== "https:" ||
    !env.BETTER_AUTH_SECRET ||
    (!preview &&
      (env.DEPLOYMENT_ENV !== "production" || !clientId || !clientSecret))
  ) {
    throw new Error("Wedding authentication is unavailable");
  }
  return betterAuth({
    baseURL: url.origin,
    basePath: authPath,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [url.origin],
    database: drizzleAdapter(db, { provider: "pg", schema }),
    databaseHooks: {
      account: {
        create: { before: discardProviderTokens },
        update: { before: discardProviderTokens },
      },
    },
    logger: { disabled: true },
    emailAndPassword: { enabled: preview, disableSignUp: !preview },
    socialProviders:
      preview || !clientId || !clientSecret
        ? {}
        : {
            google: {
              clientId,
              clientSecret,
              prompt: "select_account",
              mapProfileToUser(profile) {
                if (!approvedOwner(env, profile.email, profile.email_verified))
                  throw new APIError("FORBIDDEN", {
                    message: "Wedding access denied",
                  });
                return {};
              },
            },
          },
    session: {
      cookieCache: { enabled: false },
      expiresIn: 604800,
      updateAge: 86400,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-up/email": { window: 60, max: 5 },
        "/sign-in/social": { window: 60, max: 10 },
      },
    },
    advanced: {
      cookiePrefix: "wedding-planner",
      useSecureCookies: true,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: true,
      },
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
  });
}
