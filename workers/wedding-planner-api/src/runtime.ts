import { OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { authPath, maxPlanBytes } from "wedding-planner-contracts";
import {
  createWeddingPlannerDb,
  createPlaylistRepository,
  type PlaylistRepository,
  PlaylistError,
  createWeddingPlanRepository,
  WeddingPlanAlreadyExistsError,
  WeddingPlanConflictError,
  WeddingPlanNotFoundError,
  type WeddingPlanStore,
  type WeddingPlannerDb,
} from "wedding-planner-data";
import { createAuth, type AuthEnv } from "./auth";
import {
  registerGuestPlaylists,
  registerOwnerPlaylists,
} from "./playlist-routes";
import { planAccess } from "./plan-access";
import { registerPlanRoutes } from "./plan-routes";

type Bindings = AuthEnv & {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
};
type RuntimeEnv = {
  Bindings: Bindings;
  Variables: {
    plans: WeddingPlanStore;
    playlists: PlaylistRepository;
    db: WeddingPlannerDb;
    ownerId: string;
    ownerEmail: string;
    auth: ReturnType<typeof createAuth>;
  };
};
export type RuntimeApp = OpenAPIHono<RuntimeEnv>;

function connect(env: Bindings) {
  const url = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!url) throw new Error("Wedding database unavailable");
  return createWeddingPlannerDb(url);
}

function googleCallback(response: Response, site: string) {
  const destination = new URL("/wedding-planner/readiness", site);
  const success =
    response.status === 302 &&
    response.headers.get("location") === destination.href;
  // Never forward the provider's error description or callback parameters.
  // Only the successful callback can deliver a session to the browser.
  const headers = success ? new Headers(response.headers) : new Headers();
  const failure = response.status === 403 ? "denied" : "retry";
  destination.searchParams.set("signIn", success ? "complete" : failure);
  headers.set("location", destination.href);
  headers.set("referrer-policy", "no-referrer");
  return new Response(null, { status: 303, headers });
}

export function createRuntime() {
  const app = new OpenAPIHono<RuntimeEnv>({
    defaultHook: (result, c) => {
      if (!result.success)
        return c.json({ error: { code: "invalid_request" } }, 400);
    },
  });
  app.onError((error, c) => {
    if (error instanceof PlaylistError) {
      const code = (
        {
          400: "invalid_request",
          403: "access_denied",
          404: "song_missing",
          409: "revision_conflict",
          429: "rate_limited",
        } as const
      )[error.status];
      return c.json({ error: { code, message: error.message } }, error.status);
    }
    if (error instanceof HTTPException && error.status === 400)
      return c.json({ error: { code: "invalid_request" } }, 400);
    if (
      error instanceof WeddingPlanAlreadyExistsError ||
      error instanceof WeddingPlanConflictError
    )
      return c.json({ error: { code: "revision_conflict" } }, 409);
    if (error instanceof WeddingPlanNotFoundError)
      return c.json({ error: { code: "plan_missing" } }, 404);
    // Database and validation exceptions can include full guest records.
    if (c.var.plans) {
      console.error(
        JSON.stringify({ event: "wedding_request_failed", status: 500 }),
      );
      return c.json({ error: { code: "internal_error" } }, 500);
    }
    return c.json({ error: { code: "service_unavailable" } }, 503);
  });
  app.get("/health", (c) => c.json({ status: "ok" }));
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "private, no-store");
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: maxPlanBytes,
      onError: (c) => c.json({ error: { code: "request_too_large" } }, 413),
    }),
  );
  app.use("/api/*", async (c, next) => {
    const { client, db } = connect(c.env);
    try {
      c.set("db", db);
      c.set("auth", createAuth(db, c.env));
      c.set("playlists", createPlaylistRepository(db));
      c.set("plans", createWeddingPlanRepository(db));
      await next();
    } finally {
      await client.end({ timeout: 5 });
    }
  });
  app.get(`${authPath}/callback/google`, async (c) =>
    googleCallback(await c.var.auth.handler(c.req.raw), c.env.BETTER_AUTH_URL),
  );
  app.get(`${authPath}/get-session`, (c) => c.var.auth.handler(c.req.raw));
  app.on(
    "POST",
    [
      `${authPath}/sign-in/social`,
      `${authPath}/sign-in/email`,
      `${authPath}/sign-up/email`,
      `${authPath}/sign-out`,
    ],
    (c) => c.var.auth.handler(c.req.raw),
  );
  app.use("/api/wedding-plans/v1/*", async (c, next) => {
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      c.req.header("origin") !== new URL(c.env.BETTER_AUTH_URL).origin
    )
      return c.json({ error: { code: "access_denied" } }, 403);
    await next();
  });
  registerGuestPlaylists(app);
  app.use("/api/wedding-plans/v1/*", async (c, next) => {
    const session = await c.var.auth.api.getSession({
      headers: c.req.raw.headers,
    });
    if (!session)
      return c.json({ error: { code: "authentication_required" } }, 401);
    const access = await planAccess(c.var.db, c.env, session.user);
    if (!access) return c.json({ error: { code: "access_denied" } }, 403);
    if (!access.ownerId) {
      c.header("X-Wedding-Plan-Access", "owner-pending");
      return c.json({ error: { code: "access_denied" } }, 403);
    }
    if (access.shared) c.header("X-Wedding-Plan-Access", "shared");
    c.set("ownerId", access.ownerId);
    c.set("ownerEmail", session.user.email);
    await next();
  });
  registerPlanRoutes(app);
  registerOwnerPlaylists(app);
  return app;
}
