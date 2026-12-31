import { onRequest as proxy } from "../../../../../functions/api/finance/[[path]]";

export function onRequest(context: Parameters<typeof proxy>[0]) {
  if (
    new URL(context.request.url).hostname !== "thelongsum.com" ||
    context.env.DEPLOYMENT_ENV !== "production"
  ) {
    return new Response(null, { status: 404 });
  }
  return proxy(context);
}
