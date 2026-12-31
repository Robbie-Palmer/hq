import { registerDemo } from "./demo";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import {
  closeRuntimeDatabase,
  createRuntimeDatabase,
  FinanceResourceNotFoundError,
  FinanceValidationError,
  HouseholdAccessDeniedError,
  HouseholdAlreadyExistsError,
  HouseholdRevisionConflictError,
  IdempotencyKeyConflictError,
  type RuntimeDatabase,
  type RuntimeDatabaseClient,
} from "personal-finance-data";
import {
  approvedFinanceEmail,
  createAuth,
  financeAuthMethods,
  financeAuthPath,
  type AuthenticatedSession,
  type AuthEnv,
  type RuntimeAuth,
} from "./auth";
import {
  requireAuthorization,
  type AuthorizationPolicy,
  type AuthorizationRequest,
} from "./authorization";
import { projectAuthorization } from "./project-authorization";
import { registerProjectRoutes } from "./project-routes";

export type Bindings = AuthEnv & {
  FUND_MARKET_USER_ID?: string;
  EODHD_API_TOKEN?: string;
  FUNDFACTS_API_KEY?: string;
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
  DEPLOYMENT_ENV?: string;
};

type RuntimeVariables = {
  auth: RuntimeAuth;
  authorizationPolicy: AuthorizationPolicy;
  db: RuntimeDatabase;
  session: AuthenticatedSession | null;
  demoActorId?: string;
};

type RuntimeEnv = {
  Bindings: Bindings;
  Variables: RuntimeVariables;
};

export type RuntimeApp = OpenAPIHono<RuntimeEnv>;

export class AuthenticationRequiredError extends Error {
  constructor() {
    super("Authentication required");
    this.name = "AuthenticationRequiredError";
  }
}

type RuntimeConnection = {
  client: RuntimeDatabaseClient;
  db: RuntimeDatabase;
};

export type RuntimeDependencies = {
  authorizationPolicy: AuthorizationPolicy;
  closeDatabase: (client: RuntimeDatabaseClient) => Promise<void>;
  connectDatabase: (env: Bindings) => RuntimeConnection;
  createAuth: (db: RuntimeDatabase, env: Bindings) => RuntimeAuth;
  registerRoutes: (app: RuntimeApp) => void;
};

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  operationId: "getHealth",
  tags: ["health"],
  responses: {
    200: {
      description: "The Worker process is accepting requests.",
      content: {
        "application/json": {
          schema: z.object({ status: z.literal("ok") }),
        },
      },
    },
  },
});

const defaults: RuntimeDependencies = {
  authorizationPolicy: projectAuthorization,
  closeDatabase: closeRuntimeDatabase,
  connectDatabase: createRuntimeDatabase,
  createAuth,
  registerRoutes: registerProjectRoutes,
};

type KnownRuntimeError = {
  code: string;
  message: string;
  status: 400 | 401 | 403 | 404 | 409;
};

function classifyRuntimeError(error: Error): KnownRuntimeError | null {
  if (error instanceof AuthenticationRequiredError) {
    return { code: "authentication_required", message: error.message, status: 401 };
  }
  if (error instanceof FinanceValidationError) {
    return { code: "invalid_request", message: error.message, status: 400 };
  }
  if (error instanceof HouseholdAccessDeniedError) {
    return { code: "household_access_denied", message: error.message, status: 403 };
  }
  if (error instanceof HouseholdRevisionConflictError) {
    return { code: "revision_conflict", message: error.message, status: 409 };
  }
  if (error instanceof FinanceResourceNotFoundError) {
    return { code: "resource_not_found", message: error.message, status: 404 };
  }
  if (error instanceof IdempotencyKeyConflictError
      || error instanceof HouseholdAlreadyExistsError) {
    return { code: "command_conflict", message: error.message, status: 409 };
  }
  return null;
}

function logRequestFailure(
  context: Context<RuntimeEnv>,
  code: string,
  status: number,
): void {
  console.error(JSON.stringify({
    deployment: context.env?.DEPLOYMENT_ENV ?? "unknown",
    error_code: code,
    event: "personal_finance_request_failed",
    path: routePath(context, -1),
    status,
  }));
}

export function createRuntimeApp(
  replacements: Partial<RuntimeDependencies> = {},
): RuntimeApp {
  const dependencies = { ...defaults, ...replacements };
  const invalidRequest = (context: Context<RuntimeEnv>) => {
    logRequestFailure(context, "invalid_request", 400);
    return context.json({
      error: { code: "invalid_request", message: "Request validation failed" },
    }, 400);
  };
  const app = new OpenAPIHono<RuntimeEnv>({
    defaultHook: (result, context) => {
      if (result.success) return;
      return invalidRequest(context);
    },
  });

  app.onError((error, context) => {
    if (error instanceof HTTPException) {
      if (error.status === 400 && context.req.path.startsWith("/api/v1/")) return invalidRequest(context);
      return error.getResponse();
    }
    const known = classifyRuntimeError(error);
    if (known) {
      logRequestFailure(context, known.code, known.status);
      const message = known.message.length > 500 ? "Request validation failed" : known.message;
      return context.json({ error: { code: known.code, message } }, known.status);
    }
    logRequestFailure(context, "internal_error", 500);
    return context.json({
      error: { code: "internal_error", message: "Internal server error" },
    }, 500);
  });

  app.openapi(healthRoute, (context) => context.json({ status: "ok" }, 200));

  const authRoutes = ["/api/auth/*", "/api/finance/auth/*"];
  // The deployment probe must verify the same path as the Google callback.
  app.on(["GET", "POST"], authRoutes, async (context, next) => {
    const basePath = financeAuthPath(new URL(context.env.BETTER_AUTH_URL).origin);
    if (!context.req.path.startsWith(basePath + "/")) return context.notFound();
    await next();
  });

  app.on("GET", ["/api/auth/capabilities", "/api/finance/auth/capabilities"], (context) =>
    context.json({ methods: financeAuthMethods(context.env) }),
  );

  app.use("/api/v1/*", async (context, next) => {
    await next();
    context.header("cache-control", "private, no-store");
  });

  app.use("/api/*", async (context, next) => {
    const { client, db } = dependencies.connectDatabase(context.env);
    try {
      context.set("db", db);
      context.set("auth", dependencies.createAuth(db, context.env));
      context.set("authorizationPolicy", dependencies.authorizationPolicy);
      context.set("session", null);
      await next();
    } finally {
      await dependencies.closeDatabase(client);
    }
  });

  app.on(["GET", "POST"], authRoutes, (context) => context.var.auth.handler(context.req.raw));

  app.use("/api/*", async (context, next) => {
    const session = await context.var.auth.api.getSession({
      headers: context.req.raw.headers,
    });
    // Recheck older sessions after allow-list changes, even before cookie expiry.
    if (session && context.env?.DEPLOYMENT_ENV === "production" &&
        !approvedFinanceEmail(context.env, session.user.email, session.user.emailVerified)) {
      throw new HouseholdAccessDeniedError();
    }
    context.set("session", session);
    await next();
  });

  registerDemo(app);
  dependencies.registerRoutes(app);
  return app;
}

export function requireAuthenticatedSession(
  context: Context<RuntimeEnv>,
): AuthenticatedSession {
  const session = context.var.session;
  if (!session) throw new AuthenticationRequiredError();
  return session;
}

export function authorizeProjectRequest(
  context: Context<RuntimeEnv>,
  request: AuthorizationRequest,
): Promise<void> {
  return requireAuthorization(
    context.var.authorizationPolicy,
    requireAuthenticatedSession(context),
    request,
  );
}


export function requireHouseholdActor(context: Context<RuntimeEnv>): string {
  return context.var.demoActorId ?? requireAuthenticatedSession(context).user.id;
}
