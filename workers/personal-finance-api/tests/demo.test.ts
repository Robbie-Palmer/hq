import { exchangeRateObservations } from "personal-finance-contracts/demo-household";
import { OpenAPIHono } from "@hono/zod-openapi";
import { describe, expect, it, vi } from "vitest";
import { registerDemo } from "../src/demo";
import type { RuntimeApp } from "../src/runtime";

const { createDemo, findDemo } = vi.hoisted(() => ({ createDemo: vi.fn(), findDemo: vi.fn() }));
vi.mock("personal-finance-data", () => ({ createDemo, findDemo, demoReference: {} }));

const origin = "https://thelongsum.com";
const env = { BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: "test-secret" };
const demo = { householdId: "sample", actorId: "guest", expiresAt: new Date(Date.now() + 86_400_000) };
const cookie = "__Host-finance-demo=opaque";
const app: RuntimeApp = new OpenAPIHono();
app.use("*", async (c, next) => {
  if (c.req.header("signed-in")) c.set("session", {} as NonNullable<typeof c.var.session>);
  await next();
});
registerDemo(app);
app.get("/api/v1/households/:id/projection", (c) => c.text(c.var.demoActorId ?? "ordinary"));
function start(headers: Record<string, string>) {
  return app.request("/api/v1/demo-session", { method: "POST", headers }, env);
}

describe("temporary finance sessions", () => {
  it("rejects cross-origin and signed-in creation", async () => {
    expect((await start({ origin: "https://other.test" })).status).toBe(403);
    expect((await start({ origin, "signed-in": "yes" })).status).toBe(403);
  });

  it("issues a protected cookie and reuses it without allocating a second household", async () => {
    createDemo.mockResolvedValueOnce(demo);
    const response = await start({ origin, "x-finance-source": "visitor" });
    const header = response.headers.get("set-cookie")!;
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Strict");
    const token = header.split(";")[0]!;
    expect(token).toMatch(/^__Host-finance-demo=.+/);
    findDemo.mockResolvedValueOnce(demo);
    const reused = await start({ origin, cookie: token });
    const expected = { householdId: "sample", expiresAt: demo.expiresAt.toISOString(), exchangeRateObservations, demoReference: {} };
    expect(await response.json()).toEqual(expected);
    expect(await reused.json()).toEqual(expected);
    expect(findDemo).toHaveBeenCalledWith(undefined, createDemo.mock.calls[0]![1]);
    expect(createDemo).toHaveBeenCalledTimes(1);
  });

  it("does not issue a cookie at capacity", async () => {
    createDemo.mockResolvedValue(null);
    for (const headers of [{ origin }, { origin, "cf-connecting-ip": "192.0.2.1" }]) {
      const response = await start({ ...headers } as Record<string, string>);
      expect(response.status).toBe(429);
      expect(response.headers.has("set-cookie")).toBe(false);
    }
  });

  it("only restarts the selected demo and issues a fresh cookie", async () => {
    findDemo.mockResolvedValue(demo);
    createDemo.mockResolvedValueOnce({...demo, householdId:"new-demo"});
    const restart = (selected:string) => app.request("/api/v1/demo-session?restart=1", {
      method:"POST",headers:{origin,cookie,"x-finance-demo":selected},
    },env);
    expect((await restart("other")).status).toBe(409);
    const fresh = await restart("sample");
    expect(await fresh.json()).toMatchObject({householdId:"new-demo"});
    expect(fresh.headers.get("set-cookie")).toContain("HttpOnly");
  });

  it("limits demo access to the explicitly selected household and anonymous session", async () => {
    findDemo.mockResolvedValue(demo);
    const read = (id: string, headers: Record<string, string>) =>
      app.request("/api/v1/households/" + id + "/projection", { headers }, env);
    const selected = { "x-finance-demo": "sample", cookie };
    expect(await (await read("sample", { cookie })).text()).toBe("ordinary");
    expect(await (await read("sample", selected)).text()).toBe("guest");
    expect((await read("other", selected)).status).toBe(401);
    expect((await read("sample", { ...selected, "x-finance-demo": "other" })).status).toBe(401);
    expect((await read("sample", { ...selected, "signed-in": "yes" })).status).toBe(401);
    expect((await read("sample", { "x-finance-demo": "sample" })).status).toBe(401);
    findDemo.mockResolvedValueOnce(undefined);
    expect((await read("sample", selected)).status).toBe(401);
  });
});
