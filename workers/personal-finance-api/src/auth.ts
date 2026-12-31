import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import type { RuntimeDatabase } from "personal-finance-data";
import { schema } from "personal-finance-data/schema";

export type AuthEnv = {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  CF_PAGES_HOST?: string;
  FINANCE_ALLOWED_EMAILS?: string;
  DEPLOYMENT_ENV?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

export function financeAuthPath(origin: string) {
  return origin === "https://thelongsum.com" ? "/api/auth" : "/api/finance/auth";
}

const SESSION_SECONDS = 7 * 24 * 60 * 60;
const SESSION_UPDATE_SECONDS = 24 * 60 * 60;

export function isFinancePreviewAuthEnabled(env: AuthEnv): boolean {
  if (env.DEPLOYMENT_ENV !== "preview") return false;
  try {
    const url = new URL(env.BETTER_AUTH_URL);
    if (url.protocol === "http:") {
      return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    }
    if (url.protocol !== "https:" || !env.CF_PAGES_HOST) return false;
    const separator = url.hostname.indexOf(".");
    return separator > 0
      && /^pr-[1-9]\d*$/.test(url.hostname.slice(0, separator))
      && url.hostname.slice(separator + 1) === env.CF_PAGES_HOST.toLowerCase();
  } catch {
    return false;
  }
}

export function financeAuthMethods(env: AuthEnv): Array<"google" | "password"> {
  return isFinancePreviewAuthEnabled(env) ? ["password"] : ["google"];
}

// Pages authenticates the proxy hop with a service token. Check the visitor
// separately against the same approved addresses as the direct Access policy.
export function approvedFinanceEmail(env: AuthEnv, email: string, verified: boolean): boolean {
  if (verified !== true || !email || !env.FINANCE_ALLOWED_EMAILS) return false;
  try {
    const addresses: unknown = JSON.parse(env.FINANCE_ALLOWED_EMAILS);
    return Array.isArray(addresses) && addresses.some(
      address => typeof address === "string" && address.toLowerCase() === email.toLowerCase(),
    );
  } catch {
    return false;
  }
}

export function createAuth(db: RuntimeDatabase, env: AuthEnv) {
  const baseURL = new URL(env.BETTER_AUTH_URL).origin;
  const isPreview = isFinancePreviewAuthEnabled(env);
  if (!isPreview && (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)) {
    throw new Error("Google OAuth credentials are required in production");
  }
  return betterAuth({
    baseURL,
    basePath: financeAuthPath(baseURL),
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [baseURL],
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: {
      enabled: isPreview,
      disableSignUp: !isPreview,
      autoSignIn: isPreview,
    },
    socialProviders: isPreview
      ? {}
      : {
          google: {
            clientId: env.GOOGLE_CLIENT_ID!,
            clientSecret: env.GOOGLE_CLIENT_SECRET!,
            mapProfileToUser(profile) {
              if (!approvedFinanceEmail(env, profile.email, profile.email_verified)) {
                throw new APIError("FORBIDDEN", { message: "Finance access denied" });
              }
              return {};
            },
          },
        },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
        allowDifferentEmails: false,
      },
    },
    session: {
      cookieCache: { enabled: false },
      expiresIn: SESSION_SECONDS,
      updateAge: SESSION_UPDATE_SECONDS,
      freshAge: 15 * 60,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/social": { window: 60, max: 10 },
        "/callback/google": { window: 60, max: 20 },
        "/sign-up/email": { window: 60, max: 5 },
        "/sign-in/email": { window: 60, max: 10 },
      },
    },
    advanced: {
      cookiePrefix: "personal-finance",
      useSecureCookies: baseURL.startsWith("https://"),
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: baseURL.startsWith("https://"),
      },
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
  });
}

export type RuntimeAuth = ReturnType<typeof createAuth>;
export type AuthenticatedSession = NonNullable<
  Awaited<ReturnType<RuntimeAuth["api"]["getSession"]>>
>;
