import { type BrowserContext, expect, type Page } from "@playwright/test";
import type { PlanSnapshot } from "wedding-planner-contracts";
import { signInOwner } from "./sample-session";

// Each local browser represents a separate client for the Worker's per-IP
// sign-up limit. Use documentation addresses only on the loopback transport.
let clientNumber = 0;

export async function connect(context: BrowserContext) {
  const clientIp = `192.0.2.${++clientNumber}`;
  await context.route(
    "http://127.0.0.1:8796/api/wedding-plans/**",
    async (route) => {
      const url = new URL(route.request().url());
      url.port = "8797";
      const response = await route.fetch({
        url: url.href,
        headers: {
          ...(await route.request().allHeaders()),
          origin: "https://pr-42.wedding.example.test",
          "cf-connecting-ip": clientIp,
        },
        maxRedirects: 0,
      });
      await route.fulfill({ response });
    },
  );
}

export async function authenticate(page: Page, existingEmail?: string) {
  await connect(page.context());
  const email = await signInOwner(page, existingEmail);
  await page.goto("/wedding-planner/readiness?signIn=complete");
  return email;
}

// Setup and verification use the browser's HttpOnly session and the same
// creation and revision checks as the editor.
async function planRequest(
  page: Page,
  method: "GET" | "POST" | "PUT",
  body?: object,
) {
  const result = await page.evaluate(
    async ({ method, body }) => {
      const response = await fetch("/api/wedding-plans/v1/plan", {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    },
    { method, body },
  );
  if (method === "GET" && result.status === 404) {
    expect(result.data.error.code).toBe("plan_missing");
    return null;
  }
  expect(result.status).toBe(method === "POST" ? 201 : 200);
  return result.data as PlanSnapshot;
}

export async function openOwner(page: Page, initial?: object) {
  const expectedEmail = await authenticate(page);
  await expect(page.getByText("No plan loaded")).toBeVisible();
  if (initial)
    await planRequest(page, "POST", { expectedEmail, plan: initial });

  async function snapshot() {
    const saved = await planRequest(page, "GET");
    if (!saved) throw new Error("Expected a saved wedding plan");
    return saved;
  }
  return {
    snapshot,
    async revision() {
      return (await planRequest(page, "GET"))?.revision ?? 0;
    },
    async replace({ id, revision, plan }: PlanSnapshot) {
      await planRequest(page, "PUT", { id, expectedRevision: revision, plan });
    },
  };
}
