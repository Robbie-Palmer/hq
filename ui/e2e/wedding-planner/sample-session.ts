import { expect, type Page } from "@playwright/test";

const planPath = "/api/wedding-plans/v1/plan";
const signupPath = "/api/wedding-plans/auth/sign-up/email";
const sessionPrefix = "__Secure-wedding-planner.session_token=";

// Never replay a protected Pages request on loopback. Construct a fresh
// request with only the test session cookie and a fixed destination.
async function connectOwner(page: Page) {
  await page.route("/api/wedding-plans/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname !== planPath && pathname !== signupPath) {
      await route.abort();
      return;
    }
    const session = (await request.headerValue("cookie"))
      ?.split(/;\s*/)
      .find((cookie) => cookie.startsWith(sessionPrefix));
    const headers = new Headers({
      origin: "https://pr-42.wedding.example.test",
    });
    if (session) headers.set("cookie", session);
    const contentType = request.headers()["content-type"];
    if (contentType) headers.set("content-type", contentType);
    const response = await fetch(`http://127.0.0.1:8797${pathname}`, {
      method: request.method(),
      headers,
      body: request.postData(),
      redirect: "error",
    });
    const cookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(sessionPrefix));
    await route.fulfill({
      status: response.status,
      headers: cookie ? { "set-cookie": cookie } : {},
      contentType: response.headers.get("content-type") ?? undefined,
      body: await response.text(),
    });
  });
}

export async function signInOwner(
  page: Page,
  existingEmail?: string,
  newEmail?: string,
) {
  const denied = page.waitForResponse((response) =>
    response.url().endsWith(planPath),
  );
  await page.goto("/wedding-planner/guests?demo=1");
  expect((await denied).status()).toBe(401);
  await expect(
    page.getByRole("button", { name: "Sign in with Google" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use sample plan" }),
  ).toHaveCount(0);
  const email =
    existingEmail ?? newEmail ?? `${crypto.randomUUID()}@example.test`;
  const status = await page.evaluate(
    async ({ email, action }) =>
      (
        await fetch(`/api/wedding-plans/auth/${action}/email`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email,
            name: "Test host",
            password: "synthetic-test-session",
          }),
        })
      ).status,
    { email, action: existingEmail ? "sign-in" : "sign-up" },
  );
  expect(status).toBe(200);
  return email;
}

export async function openSampleWedding(page: Page) {
  await connectOwner(page);
  await signInOwner(page);
  await page.goto("/wedding-planner/readiness?signIn=complete");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith(planPath) &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Use sample plan" }).click();
  const created = await saved;
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  expect(id).toEqual(expect.any(String));
  const restored = page.waitForResponse(
    (response) =>
      response.url().endsWith(planPath) &&
      response.request().method() === "GET",
  );
  await page.reload();
  const reopened = await restored;
  expect(reopened.status()).toBe(200);
  expect((await reopened.json()).id).toBe(id);
  await expect(page.getByText(/fictional guests/)).toBeVisible();
}
