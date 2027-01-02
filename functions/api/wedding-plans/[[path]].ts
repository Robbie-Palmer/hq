import {
  proxyRecipeApiRequest,
  type RecipeApiProxyContext,
} from "../auth/routing";

export type WeddingContext = RecipeApiProxyContext & {
  env: {
    WEDDING_PLANNER_API_URL?: string;
    WEDDING_PLANNER_API_PREVIEW_ORIGIN_TEMPLATE?: string;
    WEDDING_ACCESS_CLIENT_ID?: string;
    WEDDING_ACCESS_CLIENT_SECRET?: string;
  };
};

function unavailable() {
  return Response.json(
    { error: { code: "service_unavailable" } },
    { status: 503, headers: { "cache-control": "no-store" } },
  );
}

export async function onRequest(context: WeddingContext) {
  const { env, request } = context;
  const url = new URL(request.url);
  const destination = url.pathname;
  const guest =
    /^\/api\/wedding-plans\/v1\/guest-playlists\/[A-Za-z0-9_-]{1,80}(?:\/(?:votes|suggestions))?$/.test(
      destination,
    );
  const owner =
    /^\/api\/wedding-plans\/v1\/playlists(?:\/[A-Za-z0-9_-]{1,80})?$/.test(
      destination,
    );
  if ((guest || owner) && url.search)
    return Response.json(
      { error: { code: "invalid_request" } },
      { status: 400 },
    );
  const preview = env.DEPLOYMENT_ENV === "preview";
  const production = env.DEPLOYMENT_ENV === "production";
  const clientId = env.WEDDING_ACCESS_CLIENT_ID;
  const secret = env.WEDDING_ACCESS_CLIENT_SECRET;
  if ((!preview && !production) || !clientId || !secret) return unavailable();

  const upstream = new Headers({
    "CF-Access-Client-Id": clientId,
    "CF-Access-Client-Secret": secret,
  });
  if (guest || owner) forwardPlaylistHeaders(request, upstream, guest);
  const response = await proxyRecipeApiRequest(
    {
      ...context,
      env: {
        ...env,
        RECIPE_API_URL: production ? env.WEDDING_PLANNER_API_URL : undefined,
        RECIPE_API_PREVIEW_ORIGIN_TEMPLATE: preview
          ? env.WEDDING_PLANNER_API_PREVIEW_ORIGIN_TEMPLATE
          : undefined,
      },
    },
    "Use the canonical Wedding Planner preview URL",
    undefined,
    () =>
      guest ||
      owner ||
      destination.startsWith("/api/wedding-plans/auth/") ||
      destination === "/api/wedding-plans/v1/plan"
        ? destination
        : "",
    "Wedding Planner",
    upstream,
  );
  // Access and the edge can serve HTML while the Worker is unavailable.
  // A missing plan is an explicit JSON response from the Worker.
  if (
    destination.startsWith("/api/wedding-plans/v1/") &&
    response.status >= 400 &&
    !response.headers.get("content-type")?.includes("application/json")
  ) {
    await response.body?.cancel();
    return unavailable();
  }
  return response;
}

function forwardPlaylistHeaders(
  request: Request,
  upstream: Headers,
  guest: boolean,
) {
  const bearer = request.headers.get("authorization");
  if (bearer && /^Bearer [a-zA-Z0-9_-]{16,128}$/i.test(bearer))
    upstream.set("authorization", bearer);
  const guestId = request.headers.get("x-wedding-guest-id");
  if (guest && guestId) upstream.set("x-wedding-guest-id", guestId);
  const source = request.headers.get("cf-connecting-ip");
  if (source) upstream.set("x-wedding-source", source);
}
