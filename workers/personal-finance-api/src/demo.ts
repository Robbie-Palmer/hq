import { exchangeRateObservations } from "personal-finance-contracts/demo-household";
import { getCookie, setCookie } from "hono/cookie";
import { createDemo, demoReference, findDemo } from "personal-finance-data";
import type { RuntimeApp } from "./runtime";

const cookie = "__Host-finance-demo";

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function registerDemo(app: RuntimeApp) {
  app.post("/api/v1/demo-session", async (context) => {
    if (context.var.session || context.req.header("origin") !== new URL(context.env.BETTER_AUTH_URL).origin) {
      return context.json({ error: "Demo unavailable for this session" }, 403);
    }
    const existing = getCookie(context, cookie);
    const current = existing && (await findDemo(context.var.db, await digest(existing)));
    const restart = context.req.query("restart") === "1";
    if (restart && (!current || current.householdId !== context.req.header("x-finance-demo"))) {
      return context.json({ error: "Demo session changed. Reload before restarting." }, 409);
    }
    if (current && !restart) return context.json({ householdId: current.householdId, expiresAt: current.expiresAt, exchangeRateObservations, demoReference });
    const token = crypto.randomUUID() + crypto.randomUUID();
    const ip = context.req.header("x-finance-source") ?? context.req.header("cf-connecting-ip") ?? "unknown";
    const source = await digest(context.env.BETTER_AUTH_SECRET + ":demo:" + ip);
    const demo = await createDemo(context.var.db, await digest(token), source);
    if (!demo) return context.json({ error: "Demo capacity reached" }, 429);
    setCookie(context, cookie, token, {
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
      path: "/",
      expires: demo.expiresAt,
    });
    return context.json({ householdId: demo.householdId, expiresAt: demo.expiresAt, exchangeRateObservations, demoReference });
  });

  // Opt in on every request. Never reinterpret a stale demo tab as a private edit.
  app.use("/api/v1/households/*", async (context, next) => {
    const selected = context.req.header("x-finance-demo");
    if (selected === undefined) return next();
    const token = getCookie(context, cookie);
    const demo = token && !context.var.session && (await findDemo(context.var.db, await digest(token)));
    if (
      !demo ||
      selected !== demo.householdId ||
      !context.req.path.startsWith("/api/v1/households/" + demo.householdId + "/")
    ) {
      return context.json({ error: { message: "Demo session ended. Reload to continue." } }, 401);
    }
    context.set("demoActorId", demo.actorId);
    await next();
  });
}
