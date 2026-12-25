import {
  traceCarrierFromSpan,
  withPostHogRequest,
  type TraceCarrier,
} from "observability";
import {
  proxyTraceTarget,
  proxyRecipeApiRequest,
  type RecipeApiProxyEnv,
} from "./api/auth/routing";

/**
 * Serves the pre-generated Markdown twin of a page from its canonical URL
 * when the client asks for Markdown (via Accept header) or looks like an
 * agent/CLI tool that isn't requesting HTML. Appending `.md` to a page URL
 * always works without this middleware; this only makes it transparent.
 */

interface Env extends RecipeApiProxyEnv {
  ASSETS: { fetch: typeof fetch };
  DEPLOYMENT_ENV?: string;
}

export interface MarkdownMiddlewareContext {
  request: Request;
  env: Env;
  data?: {
    posthogTraceCarrier?: TraceCarrier;
  };
  next: () => Promise<Response>;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const AGENT_USER_AGENTS =
  /\b(gptbot|chatgpt|oai-searchbot|claude|anthropic|perplexity|gemini|copilot|duckassist|cursor|devin|curl|wget|httpie|python-requests|python-httpx|aiohttp|go-http-client|axios|node-fetch|undici|got|libcurl|java\/|okhttp)\b/i;

function markdownPathFor(pathname: string): string | null {
  let end = pathname.length;
  while (end > 0 && pathname[end - 1] === "/") end--;
  const normalized = pathname.slice(0, end);
  if (normalized === "") return "/index.md";
  // Paths with a file extension (.md, .js, .png, ...) have no twin
  const lastSegment = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (lastSegment.includes(".")) return null;
  return `${normalized}.md`;
}

const handleRequest = async (
  context: MarkdownMiddlewareContext,
): Promise<Response> => {
  const { request } = context;
  const url = new URL(request.url);

  if (request.method !== "GET" && request.method !== "HEAD") {
    return context.next();
  }
  if (url.pathname.startsWith("/ingest") || url.pathname.startsWith("/api")) {
    return context.next();
  }

  const markdownPath = markdownPathFor(url.pathname);
  if (!markdownPath) {
    return context.next();
  }

  const accept = request.headers.get("accept") ?? "";
  const userAgent = request.headers.get("user-agent") ?? "";
  const wantsMarkdown =
    accept.includes("text/markdown") ||
    (!accept.includes("text/html") && AGENT_USER_AGENTS.test(userAgent));
  if (!wantsMarkdown) {
    return context.next();
  }

  const markdownUrl = new URL(markdownPath, url.origin);
  // Forward the original request (headers included) so conditional caching
  // (If-None-Match -> 304) keeps working for the negotiated Markdown
  const asset = await context.env.ASSETS.fetch(
    new Request(markdownUrl, {
      method: request.method,
      headers: request.headers,
      redirect: "manual",
    }),
  );
  if (!asset.ok && asset.status !== 304) {
    return context.next();
  }

  const headers = new Headers(asset.headers);
  headers.set("Content-Type", "text/markdown; charset=utf-8");
  headers.set("Vary", "Accept, User-Agent");
  headers.set("X-Markdown-Source", markdownUrl.toString());
  // Fetch forbids response bodies for 304 responses. Passing the asset's body
  // through here can throw at runtime even though the body will never be read.
  return new Response(asset.status === 304 ? null : asset.body, {
    status: asset.status,
    headers,
  });
};

export const onRequest = async (
  context: MarkdownMiddlewareContext,
): Promise<Response> => {
  const url = new URL(context.request.url);
  const isAgentDiscovery =
    url.pathname === "/.well-known/agent-configuration";
  if (!url.pathname.startsWith("/api/") && !isAgentDiscovery) {
    return handleRequest(context);
  }

  const target = proxyTraceTarget(url.pathname);
  return withPostHogRequest(
    {
      env: context.env,
      serviceName: target.serviceName,
      spanName: `${context.request.method} ${target.path}`,
      attributes: { "url.path": target.path },
      request: context.request,
      waitUntil: context.waitUntil
        ? { waitUntil: context.waitUntil.bind(context) }
        : undefined,
    },
    (span) => {
      const traceCarrier = traceCarrierFromSpan(span);
      if (traceCarrier) {
        context.data ??= {};
        context.data.posthogTraceCarrier = traceCarrier;
      }
      return isAgentDiscovery
        ? proxyRecipeApiRequest(
            context,
            "Agent Auth discovery is available on the canonical PR preview URL only",
            "Agent Auth discovery",
          )
        : handleRequest(context);
    },
  );
};
