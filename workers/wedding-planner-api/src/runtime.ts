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
} from "wedding-planner-data";
import {
  approvedOwner,
  createAuth,
  isSyntheticPreview,
  type AuthEnv,
} from "./auth";
import {
  registerGuestPlaylists,
  registerOwnerPlaylists,
} from "./playlist-routes";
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
      c.set("auth", createAuth(db, c.env));
      c.set("playlists", createPlaylistRepository(db));
      c.set("plans", createWeddingPlanRepository(db));
      await next();
    } finally {
      await client.end({ timeout: 5 });
    }
  });
  app.on(["GET", "POST"], `${authPath}/*`, (c) =>
    c.var.auth.handler(c.req.raw),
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
    const { id, email, emailVerified } = session.user;
    if (
      !isSyntheticPreview(c.env) &&
      !approvedOwner(c.env, email, emailVerified)
    )
      return c.json({ error: { code: "access_denied" } }, 403);
    c.set("ownerId", id);
    c.set("ownerEmail", email);
    await next();
  });
  registerPlanRoutes(app);
  registerOwnerPlaylists(app);
  return app;
}
