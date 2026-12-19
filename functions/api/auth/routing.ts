import {
  injectTraceContext,
  SpanKind,
  traceCarrierFromHeaders,
  traceCarrierFromSpan,
  withPostHogSpan,
  type PostHogObservabilityEnv,
  type TraceCarrier,
} from "observability";

export type AuthProxyRoutingEnv = {
  RECIPE_API_PREVIEW_ORIGIN_TEMPLATE?: string;
  CF_PAGES_HOST?: string;
};

export type RecipeApiProxyEnv = AuthProxyRoutingEnv &
  PostHogObservabilityEnv & {
    RECIPE_API_URL?: string;
  };

export function proxyTraceTarget(path: string, destination = path) {
  // Pages shares one telemetry provider per isolate. Keep the service name
  // used by existing alerts and distinguish Finance by its redacted route.
  return {
    serviceName: "recipe-pages",
    path: path.startsWith("/api/finance/") ? "/api/finance/*" : destination,
  };
}

export type PersonalFinanceApiProxyEnv = PostHogObservabilityEnv & {
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  CF_PAGES_HOST?: string;
  PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE?: string;
  PERSONAL_FINANCE_API_URL?: string;
};

export type RecipeApiProxyContext = {
  request: Request;
  env: RecipeApiProxyEnv;
  waitUntil?: (promise: Promise<unknown>) => void;
  data?: {
    posthogTraceCarrier?: TraceCarrier;
  };
};

export function proxyLeaf(
  segment: string,
  label: string,
  description: string,
): (context: RecipeApiProxyContext) => Promise<Response> {
  const pagesPrefix = `/api/${segment}`;
  const workerPrefix = `/${segment}`;

  return (context) =>
    proxyRecipeApiRequest(
      context,
      `${description} are available on the canonical PR preview URL only`,
      label,
      (path) =>
        path === pagesPrefix || path.startsWith(`${pagesPrefix}/`)
          ? `${workerPrefix}${path.slice(pagesPrefix.length)}`
          : "",
    );
}

const MAX_PROXY_PATH_LENGTH = 2_048;
const ENCODED_PATH_OCTET = /%[0-9a-f]{2}/i;

function isUnsafePathSegment(segment: string): boolean {
  const decoded = decodeURIComponent(segment);
  return (
    decoded === "." ||
    decoded === ".." ||
    decoded.includes("/") ||
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    // A residual encoded byte means the input was nested-encoded. Reject it
    // instead of repeatedly decoding attacker-controlled input.
    ENCODED_PATH_OCTET.test(decoded)
  );
}

function resolveDestinationPath(
  pathname: string,
  rewritePath?: (path: string) => string,
): string | null {
  const destinationPath = rewritePath?.(pathname) ?? pathname;
  if (
    !destinationPath.startsWith("/") ||
    destinationPath.length > MAX_PROXY_PATH_LENGTH
  )
    return null;

  try {
    const segments = destinationPath.split("/");
    const hasEmptyMiddleSegment = segments.slice(1, -1).includes("");
    const hasUnsafeSegment = segments.some(isUnsafePathSegment);
    return hasEmptyMiddleSegment || hasUnsafeSegment ? null : destinationPath;
  } catch {
    return null;
  }
}

const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "authorization",
  "cf-access-jwt-assertion",
  "cf-connecting-ip",
  "content-type",
  "cookie",
  "idempotency-key",
  "origin",
  "traceparent",
  "tracestate",
  "referer",
  "sec-websocket-protocol",
  "user-agent",
  "upgrade",
  "x-posthog-distinct-id",
  "x-posthog-session-id",
  "x-forwarded-for",
] as const;

export function previewApiBase(
  requestURL: URL,
  env: AuthProxyRoutingEnv,
): string | null | undefined {
  if (!env.CF_PAGES_HOST || !env.RECIPE_API_PREVIEW_ORIGIN_TEMPLATE) {
    return undefined;
  }

  const pagesHost = env.CF_PAGES_HOST.toLowerCase();
  const requestHost = requestURL.hostname.toLowerCase();
  if (requestHost === pagesHost || !requestHost.endsWith(`.${pagesHost}`)) {
    return undefined;
  }

  const alias = requestHost.slice(0, -(pagesHost.length + 1));
  const match = /^pr-(\d+)$/.exec(alias);
  const prNumber = match?.[1];
  if (!prNumber) return null;

  const candidate = env.RECIPE_API_PREVIEW_ORIGIN_TEMPLATE.replace(
    "{pr}",
    prNumber,
  );
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function logProxyRequest(
  logLabel: string | undefined,
  request: Request,
  path: string,
  destination: string,
): void {
  if (!logLabel) return;
  console.log(
    JSON.stringify({
      message: `${logLabel} proxy request`,
      method: request.method,
      path,
      destination,
    }),
  );
}

function logProxyFailure(logLabel: string | undefined, error: unknown): void {
  if (!logLabel) return;
  console.error(
    JSON.stringify({
      message: `${logLabel} proxy request failed`,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

function logProxyResponse(
  logLabel: string | undefined,
  response: Response,
): void {
  if (!logLabel) return;
  console.log(
    JSON.stringify({
      message: `${logLabel} proxy response`,
      status: response.status,
    }),
  );
}

function withoutUpstreamAccessCookie(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  for (const cookie of response.headers.getSetCookie()) {
    if (!cookie.toLowerCase().startsWith("cf_authorization=")) {
      headers.append("set-cookie", cookie);
    }
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

function hasWebSocketUpgrade(headers: Headers): boolean {
  return headers.get("upgrade")?.toLowerCase() === "websocket";
}

function forwardedHeaders(request: Request): Headers {
  const headers = new Headers();
  const isWebSocketUpgrade =
    request.method === "GET" && hasWebSocketUpgrade(request.headers);
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const isWebSocketHeader =
      name === "upgrade" || name === "sec-websocket-protocol";
    if (!isWebSocketUpgrade && isWebSocketHeader) continue;
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

// Capture the upstream response before Pages hands it back through middleware.
// A 101 alone doesn't tell us whether the runtime supplied a usable socket.
function pantryRealtimeResponseAttributes(response: Response) {
  return {
    "http.response.status_code": response.status,
    "app.websocket.attached":
      "webSocket" in response && response.webSocket != null,
  };
}

async function fetchUpstream(apiLabel: string, request: Request) {
  try {
    return await fetch(request);
  } catch (error) {
    // The telemetry wrapper records exceptions, including URLs in network errors.
    if (apiLabel === "Personal Finance") throw new Error("Finance upstream request failed");
    throw error;
  }
}

export async function proxyRecipeApiRequest(
  context: RecipeApiProxyContext,
  invalidPreviewMessage: string,
  logLabel?: string,
  rewritePath?: (path: string) => string,
  apiLabel = "Recipe",
  upstreamHeaders?: HeadersInit,
): Promise<Response> {
  const url = new URL(context.request.url);
  const previewBase = previewApiBase(url, context.env);
  if (previewBase === null) {
    return Response.json({ error: invalidPreviewMessage }, { status: 503 });
  }

  const apiBase = previewBase || context.env.RECIPE_API_URL;
  if (!apiBase) {
    return Response.json(
      { error: `${apiLabel} API URL is not configured` },
      { status: 503 },
    );
  }

  const destinationPath = resolveDestinationPath(url.pathname, rewritePath);
  if (!destinationPath) {
    return Response.json({ error: "Invalid API path" }, { status: 400 });
  }

  let destinationUrl: URL;
  try {
    destinationUrl = new URL(apiBase);
  } catch {
    return Response.json(
      { error: `Invalid ${apiLabel} API URL` },
      { status: 503 },
    );
  }
  if (destinationUrl.protocol !== "https:") {
    return Response.json(
      { error: `${apiLabel} API URL must use HTTPS` },
      { status: 503 },
    );
  }
  destinationUrl.pathname = destinationPath;
  destinationUrl.search = url.search;
  const destination = destinationUrl.toString();
  const headers = forwardedHeaders(context.request);
  for (const [name, value] of new Headers(upstreamHeaders)) {
    headers.set(name, value);
  }
  const target = proxyTraceTarget(url.pathname, destinationPath);
  const isPantryRealtime = destinationPath === "/pantry/realtime";

  logProxyRequest(
    logLabel,
    context.request,
    url.pathname,
    `${apiBase}${destinationPath}`,
  );

  const body = ["GET", "HEAD"].includes(context.request.method)
    ? undefined
    : await context.request.arrayBuffer();

  let response: Response;
  try {
    response = await withPostHogSpan(
      {
        env: context.env,
        serviceName: target.serviceName,
        spanName: `HTTP ${context.request.method} ${apiLabel.toLowerCase()}-api`,
        kind: SpanKind.CLIENT,
        traceCarrier:
          context.data?.posthogTraceCarrier ??
          traceCarrierFromHeaders(context.request.headers),
        attributes: {
          "http.request.method": context.request.method,
          "server.address": destinationUrl.hostname,
          "url.path": target.path,
          ...(isPantryRealtime && {
            "app.websocket.requested": hasWebSocketUpgrade(
              context.request.headers,
            ),
            "app.websocket.forwarded": hasWebSocketUpgrade(headers),
          }),
        },
        resultAttributes: isPantryRealtime
          ? pantryRealtimeResponseAttributes
          : undefined,
        waitUntil: context.waitUntil
          ? {
              waitUntil: (promise) => context.waitUntil?.(promise),
            }
          : undefined,
      },
      async (span) =>
        fetchUpstream(
          apiLabel,
          new Request(destination, {
            method: context.request.method,
            headers: injectTraceContext(
              headers,
              traceCarrierFromSpan(span),
            ),
            body,
            redirect: "manual",
          }),
        ),
    );
  } catch (error) {
    logProxyFailure(logLabel, error);
    return Response.json(
      { error: `Failed to reach the ${apiLabel.toLowerCase()} API` },
      { status: 502 },
    );
  }

  logProxyResponse(logLabel, response);

  return apiLabel === "Recipe" ? response : withoutUpstreamAccessCookie(response);
}

function financeDestinationPath(path: string): string {
  const prefix = "/api/finance";
  if (path === `${prefix}/auth` || path.startsWith(`${prefix}/auth/`)) {
    return path;
  }
  if (path === `${prefix}/v1` || path.startsWith(`${prefix}/v1/`)) {
    return `/api${path.slice(prefix.length)}`;
  }
  return "";
}

export function proxyPersonalFinanceApiRequest(
  context: RecipeApiProxyContext & { env: PersonalFinanceApiProxyEnv },
): Promise<Response> | Response {
  const accessClientId = context.env.CF_ACCESS_CLIENT_ID;
  const accessClientSecret = context.env.CF_ACCESS_CLIENT_SECRET;
  const deployment = context.env.DEPLOYMENT_ENV;
  const deployed = deployment === "preview" || deployment === "production";
  if ((deployed || accessClientId || accessClientSecret) && (!accessClientId || !accessClientSecret)) {
    return Response.json(
      { error: "Personal Finance upstream authentication is incomplete" },
      { status: 503 },
    );
  }

  return proxyRecipeApiRequest(
    {
      ...context,
      env: {
        ...context.env,
        RECIPE_API_URL: deployment === "preview" ? undefined : context.env.PERSONAL_FINANCE_API_URL,
        RECIPE_API_PREVIEW_ORIGIN_TEMPLATE:
          deployment === "production" ? undefined : context.env.PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE,
      },
    },
    "Personal Finance is available on the canonical PR preview URL only",
    undefined, // Finance paths and upstream errors may contain private account identifiers.
    financeDestinationPath,
    "Personal Finance",
    accessClientId && accessClientSecret
      ? {
          "CF-Access-Client-Id": accessClientId,
          "CF-Access-Client-Secret": accessClientSecret,
        }
      : undefined,
  );
}
