import { readFile } from "node:fs/promises";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

// Use the real Worker on loopback and a fictional Pages origin. Chromium
// handles the session cookie and every response comes from the application.
async function connect(context: BrowserContext) {
  await context.route("**/api/wedding-plans/**", async (route) => {
    const url = new URL(route.request().url());
    url.port = "8797";
    const response = await route.fetch({
      url: url.href,
      headers: {
        ...(await route.request().allHeaders()),
        origin: "https://pr-42.wedding.example.test",
      },
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
}

async function signInAndCopy(page: Page) {
  await connect(page.context());
  await page.goto("/wedding-planner/exports?demo=1");
  const email = `${crypto.randomUUID()}@example.test`;
  const status = await page.evaluate(
    async (email) =>
      (
        await fetch("/api/wedding-plans/auth/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email,
            name: "Test host",
            password: "synthetic-test-session",
          }),
        })
      ).status,
    email,
  );
  expect(status).toBe(200);
  await page.getByRole("button", { name: "Check server" }).click();
  await page.getByRole("button", { name: `Copy to ${email} and open` }).click();
  await expect(
    page.getByText("Editing the server plan", { exact: true }),
  ).toBeVisible();
}

test("copies a plan, shares a playlist with an isolated guest, moderates and signs out", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await signInAndCopy(page);
  await page.getByRole("link", { name: "Music", exact: true }).first().click();
  await page
    .getByRole("button", { name: "Create playlist", exact: true })
    .click();
  await page.getByRole("button", { name: "Create guest link" }).click();
  await expect(
    page.getByText("Guest link created", { exact: true }),
  ).toBeVisible();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy guest link" }).click();
  await expect(
    page.getByText("Guest link copied", { exact: true }),
  ).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const guest = await browser.newContext({ baseURL });
  try {
    await connect(guest);
    const view = await guest.newPage();
    await view.goto(link);
    await view.getByLabel("Your name").fill("Sam");
    await view.getByLabel("Song title").fill("Test request");
    await view.getByLabel("Artist", { exact: true }).fill("Test artist");
    await view.getByRole("button", { name: "Add suggestion" }).click();
    const card = view.getByRole("article").filter({ hasText: "Test request" });
    await card.getByRole("button").click();
    await expect(card.getByRole("button")).toContainText("1");
    expect(
      await view.evaluate(
        async () => (await fetch("/api/wedding-plans/v1/plan")).status,
      ),
    ).toBe(401);
    await page.reload();
    await page.getByRole("button", { name: "Get guest changes" }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByRole("button", { name: "Publish changes" }).click();
    await expect(page.getByText("Guest playlist updated")).toBeVisible();
    await view.reload();
    await expect(card.getByRole("button")).toContainText("1");
    await page
      .getByRole("link", { name: "Exports", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByText("Browser plan", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        async () => (await fetch("/api/wedding-plans/v1/plan")).status,
      ),
    ).toBe(401);
  } finally {
    await guest.close();
  }
});

test("a stale tab can export its edits without overwriting the saved milestone", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await signInAndCopy(page);
  const other = await context.newPage();
  // A sign-in return checks the session and offers the existing plan.
  await other.goto("/wedding-planner/exports?signIn=complete");
  await expect(other).toHaveURL(/\/wedding-planner\/exports$/);
  await expect(other.getByText("Browser plan", { exact: true })).toBeVisible();
  await other.getByRole("button", { name: /Open server plan/ }).click();
  await expect(
    other.getByText("Editing the server plan", { exact: true }),
  ).toBeVisible();
  const settings = "/wedding-planner/readiness/settings";
  const input = "#readiness-milestone-name";
  for (const tab of [page, other]) {
    await tab.goto(settings);
    await expect(tab.locator(input)).toBeVisible();
  }
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/v1/plan"),
  );
  await page.locator(input).fill("Venue confirmed");
  expect((await saved).status()).toBe(200);
  await other.locator(input).fill("Keep this draft");
  await expect(other.getByText(/The server plan changed/)).toBeVisible();
  await expect(other.getByRole("button", { name: "Retry save" })).toHaveCount(
    0,
  );
  const backup = other.waitForEvent("download");
  await other.getByRole("button", { name: "Download unsaved draft" }).click();
  const file = await readFile(await (await backup).path(), "utf8");
  expect(JSON.parse(file).readiness.milestones).toContainEqual(
    expect.objectContaining({ name: "Keep this draft" }),
  );
  await page.reload();
  await expect(page.locator(input)).toHaveValue("Venue confirmed");
});
