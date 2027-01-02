import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { authenticate, connect } from "./owner-api";
import { signInOwner } from "./sample-session";

async function signInAndCreate(page: Page) {
  await authenticate(page);
  await page.getByRole("button", { name: "Use sample plan" }).click();
  await expect(page.getByText(/fictional guests/)).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("wedding-planner:plan:v2")),
  ).toBeNull();
}

test("creates a private plan, shares a playlist with an isolated guest, moderates and signs out", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await signInAndCreate(page);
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
    await expect(card.getByRole("button")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(view.getByLabel("Your name")).toHaveValue("");
    await page
      .getByRole("link", { name: "Exports", exact: true })
      .first()
      .click();
    const second = await context.newPage();
    await second.goto("/wedding-planner/guests");
    await expect(
      second.getByRole("heading", { name: "Guests", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    for (const tab of [page, second]) {
      await expect(tab.getByText("Sign in with Google")).toBeVisible();
      await expect(tab.getByText(/fictional guests/)).toHaveCount(0);
    }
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
  await signInAndCreate(page);
  const other = await context.newPage();
  await other.goto("/wedding-planner/exports");
  await expect(other.getByText(/fictional guests/)).toBeVisible();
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

test("a fresh browser opens the same owner's saved guest list after signing in", async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await authenticate(page);
  await page.getByLabel("First partner").fill("River");
  await page.getByLabel("Second partner").fill("Sam");
  await page.getByRole("button", { name: "Start a new plan" }).click();
  await page.getByRole("link", { name: "Add your first guest" }).click();
  await page.getByLabel("New guest name").fill("Taylor");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/v1/plan"),
  );
  await page.getByRole("button", { name: "Add guest" }).click();
  expect((await saved).status()).toBe(200);

  const device = await browser.newContext({ baseURL });
  try {
    const other = await device.newPage();
    await authenticate(other, email);
    await other.goto("/wedding-planner/guests");
    await expect(
      other.getByRole("button", { name: /Taylor/ }).first(),
    ).toBeVisible();
    expect(
      await other.evaluate(() =>
        localStorage.getItem("wedding-planner:plan:v2"),
      ),
    ).toBeNull();
  } finally {
    await device.close();
  }
});

async function checkDraftWarning(page: Page, label: string) {
  const input = page.getByLabel(label, { exact: true });
  await input.fill("Unsubmitted draft");
  const [warning] = await Promise.all([
    page.waitForEvent("dialog", { timeout: 5_000 }).then(async (dialog) => {
      await dialog.dismiss();
      return dialog.type();
    }),
    page.getByRole("button", { name: "Refresh plan" }).click(),
  ]);
  expect(warning).toBe("beforeunload");
  await expect(input).toHaveValue("Unsubmitted draft");
  await input.clear();
}

test("two partners sign in separately, share changes and keep a conflicting draft", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  // Retries share the database. Recreate the partner-before-owner condition.
  execFileSync("bash", [
    "../packages/wedding-planner-data/scripts/reset-browser-pair.sh",
  ]);
  const device = await browser.newContext({ baseURL });
  try {
    const partner = await device.newPage();
    await connect(device);
    await signInOwner(partner, undefined, "ash@example.test");
    await partner.reload();
    await expect(
      partner.getByText(/partner needs to sign in once/),
    ).toBeVisible();
    await expect(partner.getByText("Use sample plan")).toHaveCount(0);
    await connect(page.context());
    await signInOwner(page, undefined, "river@example.test");
    await page.reload();
    await expect(page.getByText(/You and your partner share/)).toBeVisible();
    await partner.getByRole("button", { name: "Try again" }).click();
    await partner.getByRole("button", { name: "Use sample plan" }).click();
    await expect(partner.getByText(/fictional guests/)).toBeVisible();
    await partner.goto("/wedding-planner/guests");
    await checkDraftWarning(partner, "New guest name");
    await partner.goto("/wedding-planner/music");
    await partner
      .getByRole("button", { name: "Create playlist", exact: true })
      .click();
    await expect(
      partner.getByRole("button", { name: "Refresh plan" }),
    ).toBeEnabled();
    await checkDraftWarning(partner, "Song title");
    const path = "/wedding-planner/readiness/settings";
    const field = "#readiness-milestone-name";
    for (const tab of [page, partner]) {
      await tab.goto(path);
      await expect(tab.locator(field)).toBeVisible();
    }
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/v1/plan"),
    );
    await page.locator(field).fill("Ceremony booked");
    expect((await saved).status()).toBe(200);
    const refresh = partner.getByRole("button", { name: "Refresh plan" });
    await refresh.click();
    await expect(partner.locator(field)).toHaveValue("Ceremony booked");
    const next = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/v1/plan"),
    );
    await page.locator(field).fill("Venue booked");
    expect((await next).status()).toBe(200);
    await partner.locator(field).fill("Unsaved edit");
    await expect(
      partner.getByRole("button", { name: "Download unsaved draft" }),
    ).toBeVisible();
    await expect(refresh).toBeDisabled();
    await page.reload();
    await expect(page.locator(field)).toHaveValue("Venue booked");
  } finally {
    await device.close();
  }
});
