import { proxyPersonalFinanceApiRequest } from "../../../../functions/api/auth/routing";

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
  return proxyPersonalFinanceApiRequest(context, "standalone");
}
