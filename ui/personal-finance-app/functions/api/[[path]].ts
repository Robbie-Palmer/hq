import { traceCarrierFromSpan, withPostHogRequest } from "observability";
import {
  proxyPersonalFinanceApiRequest,
  standaloneFinanceTraceTarget,
} from "../../../../functions/api/auth/routing";

export function onRequest(
  context: Parameters<typeof proxyPersonalFinanceApiRequest>[0],
) {
  const { origin, pathname } = new URL(context.request.url);
  if (
    origin !== "https://thelongsum.com" ||
    context.env.DEPLOYMENT_ENV !== "production" ||
    !(pathname.startsWith("/api/auth/") || pathname.startsWith("/api/v1/"))
  ) {
    return new Response(null, { status: 404 });
  }
  const { serviceName, path } = standaloneFinanceTraceTarget;
  return withPostHogRequest(
    {
      env: context.env,
      serviceName,
      request: context.request,
      spanName: `${context.request.method} ${path}`,
      attributes: {
        "url.path": path,
        posthogDistinctId: undefined,
        sessionId: undefined,
      },
      waitUntil: context.waitUntil
        ? { waitUntil: context.waitUntil.bind(context) }
        : undefined,
    },
    (span) =>
      proxyPersonalFinanceApiRequest(
        {
          ...context,
          data: {
            ...context.data,
            posthogTraceCarrier: traceCarrierFromSpan(span),
          },
        },
        "standalone",
      ),
  );
}
