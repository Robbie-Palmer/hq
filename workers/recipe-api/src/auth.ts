import { betterAuth } from "better-auth";
import { admin, lastLoginMethod } from "better-auth/plugins";
import { withCloudflare } from "better-auth-cloudflare";
import {
  createAgentAuthSecondaryStorage,
  createBetterAuthRateLimitStorage,
} from "agent-auth";
import {
  and,
  DrizzleQueryError,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "recipe-db";
import * as schema from "recipe-db/schema";
import { createRecipeAgentAuthPlugin } from "./agent-auth";
import {
  agentApprovalReauthentication,
  validateAgentApprovalReauthIdentity,
} from "./agent-reauthentication";
import { enforceRateLimit } from "./http/rate-limit";
import { createHouseholdNotification } from "./notifications";
import { purgeMutationHistoryForUser } from "./pantry/repositories/mutation-ledger-repository";
import {
  canonicalEmailIsAvailable,
  syncCanonicalUserEmail,
  syncLinkedAccountEmails,
} from "./user-emails";

type AuthEnv = {
  BETTER_AUTH_URL: string;
  DEPLOYMENT_ENV?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  BETTER_AUTH_SECRET: string;
  ARTIFACTS?: R2Bucket;
  RECIPE_INGEST_WORKFLOW?: Workflow;
};

type PreviewAuthEnv = Pick<AuthEnv, "BETTER_AUTH_URL" | "DEPLOYMENT_ENV">;

type CreateAuthOptions = {
  allowPreviewSignUp?: boolean;
  autoSignInPreviewSignUp?: boolean;
};

export function isLocalPreviewAuthEnabled(env: PreviewAuthEnv): boolean {
  if (env.DEPLOYMENT_ENV !== "preview") return false;

  try {
    const url = new URL(env.BETTER_AUTH_URL);
    return (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function isPreviewAuthEnabled(env: PreviewAuthEnv): boolean {
  if (isLocalPreviewAuthEnabled(env)) return true;
  if (env.DEPLOYMENT_ENV !== "preview") return false;

  try {
    const url = new URL(env.BETTER_AUTH_URL);
    return (
      url.protocol === "https:" &&
      /^pr-[1-9]\d*\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.pages\.dev$/i.test(
        url.hostname,
      )
    );
  } catch {
    return false;
  }
}

function rateLimitStorage(db: Db) {
  return createBetterAuthRateLimitStorage({
    namespace: "auth",
    adapter: {
      consume: (key, rule) =>
        enforceRateLimit(db, key, { ...rule, failClosed: true }),
      get: async (key) => {
        const [row] = await db
          .select({
            count: schema.appRateLimit.count,
            windowStart: schema.appRateLimit.windowStart,
          })
          .from(schema.appRateLimit)
          .where(eq(schema.appRateLimit.key, key))
          .limit(1);
        return row
          ? { count: row.count, lastRequest: row.windowStart.getTime() }
          : undefined;
      },
      set: async (key, value) => {
        const windowStart = new Date(value.lastRequest);
        await db
          .insert(schema.appRateLimit)
          .values({ key, count: value.count, windowStart })
          .onConflictDoUpdate({
            target: schema.appRateLimit.key,
            set: { count: value.count, windowStart },
          });
      },
    },
  });
}

const connectionFailures = new Set([
  "CONNECTION_CLOSED",
  "ECONNRESET",
  "EPIPE",
  "08001", // unable to establish connection
  "08003", // connection does not exist
  "08006", // connection failure
]);

function authReadFailure(cause: unknown) {
  if (cause instanceof Error && cause.message === "Network connection lost.") {
    return { code: "NETWORK_LOST", retryable: true };
  }
  if (
    !(cause instanceof Error) ||
    !("code" in cause) ||
    typeof cause.code !== "string"
  ) {
    return { code: "unknown", retryable: false };
  }
  const { code } = cause;
  if (connectionFailures.has(code)) return { code, retryable: true };
  // Hyperdrive also uses 58000 for permanent configuration errors.
  return {
    code: /^[0-9A-Z]{5}$/.test(code) ? code : "unknown",
    retryable: code === "58000" && cause.message === "Internal error.",
  };
}

async function readAuthEntry(
  db: Db,
  key: string,
  retry = true,
): Promise<{ value: string; expiresAt: Date } | null> {
  try {
    const [entry] = await db
      .select({
        value: schema.authSecondaryStorage.value,
        expiresAt: schema.authSecondaryStorage.expiresAt,
      })
      .from(schema.authSecondaryStorage)
      .where(eq(schema.authSecondaryStorage.key, key))
      .limit(1);
    return entry ?? null;
  } catch (error) {
    if (!(error instanceof DrizzleQueryError)) throw error;
    const { code, retryable } = authReadFailure(error.cause);
    if (retry && retryable) {
      console.warn("Retrying auth storage read", { code });
      await new Promise((resolve) => setTimeout(resolve, 100));
      return readAuthEntry(db, key, false);
    }
    // Better Auth logs the error message. Drizzle includes the session key in it.
    throw new Error(`Auth storage read failed (${code})`);
  }
}

function authSecondaryStorage(db: Db) {
  return createAgentAuthSecondaryStorage({
    adapter: {
      read: (key) => readAuthEntry(db, key),
      reserve: (key, value, expiresAt, now) =>
        db.transaction(async (tx) => {
          await tx
            .delete(schema.authSecondaryStorage)
            .where(lte(schema.authSecondaryStorage.expiresAt, now));
          const [reservation] = await tx
            .insert(schema.authSecondaryStorage)
            .values({ key, value, expiresAt })
            .onConflictDoNothing()
            .returning({ key: schema.authSecondaryStorage.key });
          return reservation !== undefined;
        }),
      takeLive: async (key, now) => {
        const [entry] = await db
          .delete(schema.authSecondaryStorage)
          .where(
            and(
              eq(schema.authSecondaryStorage.key, key),
              or(
                isNull(schema.authSecondaryStorage.expiresAt),
                gt(schema.authSecondaryStorage.expiresAt, now),
              ),
            ),
          )
          .returning({ value: schema.authSecondaryStorage.value });
        return entry?.value ?? null;
      },
      increment: async (key, expiresAt) => {
        const [entry] = await db
          .insert(schema.authSecondaryStorage)
          .values({ key, value: "1", expiresAt })
          .onConflictDoUpdate({
            target: schema.authSecondaryStorage.key,
            set: {
              value: sql`${schema.authSecondaryStorage.value}::bigint + 1`,
            },
          })
          .returning({ value: schema.authSecondaryStorage.value });
        return Number(entry?.value ?? 1);
      },
      write: async (key, value, expiresAt) => {
        await db
          .insert(schema.authSecondaryStorage)
          .values({ key, value, expiresAt })
          .onConflictDoUpdate({
            target: schema.authSecondaryStorage.key,
            set: { value, expiresAt },
          });
      },
      delete: async (key) => {
        await db
          .delete(schema.authSecondaryStorage)
          .where(eq(schema.authSecondaryStorage.key, key));
      },
    },
  });
}

export function createAuth(
  db: Db,
  env: AuthEnv,
  options: CreateAuthOptions = {},
) {
  const baseURL = new URL(env.BETTER_AUTH_URL).origin;
  const isSecure = baseURL.startsWith("https://");
  const isPreview = isPreviewAuthEnabled(env);
  const socialProviders = isPreview
    ? {}
    : {
        google: {
          clientId: env.GOOGLE_CLIENT_ID ?? "",
          clientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
        },
        github: {
          clientId: env.GITHUB_CLIENT_ID ?? "",
          clientSecret: env.GITHUB_CLIENT_SECRET ?? "",
        },
      };

  async function handleAccountDeletion(deletedUser: { id: string; name: string }) {
    const [membership] = await db
      .select({
        householdId: schema.member.organizationId,
        role: schema.member.role,
        householdName: schema.organization.name,
      })
      .from(schema.member)
      .innerJoin(
        schema.organization,
        eq(schema.member.organizationId, schema.organization.id),
      )
      .where(eq(schema.member.userId, deletedUser.id))
      .limit(1);
    if (!membership) {
      await db.transaction((tx) =>
        purgeMutationHistoryForUser(tx, deletedUser.id),
      );
      return;
    }

    if (membership.role !== "owner") {
      const [owner] = await db
        .select({ userId: schema.member.userId })
        .from(schema.member)
        .where(
          and(
            eq(schema.member.organizationId, membership.householdId),
            eq(schema.member.role, "owner"),
          ),
        )
        .limit(1);
      await db.transaction(async (tx) => {
        if (owner) {
          await createHouseholdNotification(tx, {
            recipientUserIds: [owner.userId],
            kind: "household_member_left",
            actor: deletedUser,
            household: {
              id: membership.householdId,
              name: membership.householdName,
            },
          });
        }
        await purgeMutationHistoryForUser(tx, deletedUser.id);
      });
      return;
    }

    await db.transaction(async (tx) => {
      await purgeMutationHistoryForUser(tx, deletedUser.id);
      const [lockedHousehold] = await tx
        .select({ id: schema.organization.id, name: schema.organization.name })
        .from(schema.organization)
        .where(eq(schema.organization.id, membership.householdId))
        .for("update")
        .limit(1);
      if (!lockedHousehold) return;

      const otherMembers = await tx
        .select({ userId: schema.member.userId })
        .from(schema.member)
        .where(eq(schema.member.organizationId, membership.householdId));
      const otherUserIds = otherMembers
        .map(({ userId }) => userId)
        .filter((userId) => userId !== deletedUser.id);
      await createHouseholdNotification(tx, {
        recipientUserIds: otherUserIds,
        kind: "household_deleted",
        actor: deletedUser,
        household: {
          id: membership.householdId,
          name: lockedHousehold.name,
        },
      });
      if (otherUserIds.length > 0) {
        await tx
          .update(schema.recipe)
          .set({ visibility: "private" })
          .where(
            and(
              eq(schema.recipe.visibility, "household"),
              inArray(schema.recipe.userId, otherUserIds),
            ),
          );
      }
      await tx
        .delete(schema.organization)
        .where(eq(schema.organization.id, membership.householdId));
    });
  }

  return betterAuth({
    baseURL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    ...withCloudflare(
      {
        postgres: { db, options: { schema } },
        autoDetectIpAddress: false,
        geolocationTracking: false,
      },
      {
        plugins: [
          admin(),
          lastLoginMethod(),
          agentApprovalReauthentication(),
          createRecipeAgentAuthPlugin(db, {
            artifacts: env.ARTIFACTS,
            workflow: env.RECIPE_INGEST_WORKFLOW,
          }),
        ],
        emailAndPassword: {
          enabled: isPreview,
          disableSignUp: !options.allowPreviewSignUp,
          autoSignIn: options.autoSignInPreviewSignUp ?? false,
        },
        socialProviders,
        account: {
          accountLinking: {
            enabled: true,
            trustedProviders: ["google", "github"],
            allowDifferentEmails: true,
          },
        },
        user: {
          validateUserInfo: ({ user }) =>
            validateAgentApprovalReauthIdentity(user.id),
          deleteUser: {
            enabled: true,
          },
        },
        databaseHooks: {
          user: {
            create: {
              before: async (user) =>
                canonicalEmailIsAvailable(db, user.email),
              after: async (user) => syncCanonicalUserEmail(db, user),
            },
            update: {
              after: async (user) => syncCanonicalUserEmail(db, user),
            },
            delete: {
              before: async (user) => handleAccountDeletion(user),
            },
          },
          account: {
            create: {
              after: async (account) => syncLinkedAccountEmails(db, account),
            },
            update: {
              after: async (account) => syncLinkedAccountEmails(db, account),
            },
          },
        },
        session: { cookieCache: { enabled: false } },
        rateLimit: {
          enabled: true,
          window: 60,
          max: 100,
          customRules: {
            "/sign-in/social": { window: 60, max: 20 },
          },
          customStorage: rateLimitStorage(db),
        },
        advanced: {
          useSecureCookies: isSecure,
          defaultCookieAttributes: {
            httpOnly: true,
            secure: isSecure,
            sameSite: "lax",
          },
          ipAddress: {
            ipAddressHeaders: ["cf-connecting-ip"],
          },
        },
      },
    ),
    // withCloudflare replaces secondaryStorage with its KV adapter or
    // undefined. Apply the PostgreSQL adapter after its returned options so
    // Agent Auth replay protection survives across Worker requests.
    secondaryStorage: authSecondaryStorage(db),
  });
}

export type Auth = ReturnType<typeof createAuth>;
