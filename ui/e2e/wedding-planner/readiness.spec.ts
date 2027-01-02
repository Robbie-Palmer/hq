import { expect, test } from "@playwright/test";

import { openOwner } from "./owner-api";

const url = "/wedding-planner/readiness";

for (const width of [360, 1280]) {
  test(`readiness overview at ${width}px`, async ({ page }, testInfo) => {
    const api = await openOwner(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 800 });
    const main = page.getByRole("main");
    async function capture(name: string) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await main.screenshot({ path: testInfo.outputPath(`${name}.png`) });
      await testInfo.attach(name, {
        path: testInfo.outputPath(`${name}.png`),
        contentType: "image/png",
      });
    }
    await page.goto(url);
    await expect(main.getByText("No plan loaded")).toBeVisible();
    await capture("empty");
    await main.getByRole("button", { name: "Use sample plan" }).click();
    await expect(main.getByText("Resolve first")).toBeVisible();
    await expect(main.locator("details[open]")).toHaveCount(0);
    await expect(main.locator("summary").first()).toBeInViewport();
    await capture("dense");
    await main.getByText("Guest responses").click();
    await main.getByRole("link", { name: /Uma Hart.*Invitation/ }).click();
    await expect(page).toHaveURL(/guests\?guest=uma$/);
    await expect(page.locator(".guest-detail")).toContainText("Uma Hart");
    if (width === 360)
      await page.getByText("Sections", { exact: true }).click();
    await page
      .getByRole("link", { name: "Seating", exact: true })
      .first()
      .click();
    await expect(main.getByRole("heading", { name: "Tables" })).toBeVisible();
    await expect(page.getByText("Saving changes…")).toHaveCount(0);
    await page.reload();
    await expect(main.getByRole("heading", { name: "Tables" })).toBeVisible();
    const saved = await api.snapshot();
    const { plan } = saved;
    const milestone = plan.readiness.milestones[0]!;
    milestone.check_ids = ["guest_metadata"];
    milestone.required_guest_fields = [];
    plan.guests[0]!.private_notes = ["Secret speech"];
    await api.replace(saved);
    await page.goto(url);
    await expect(main.getByText(/All enabled checks are clear/)).toBeVisible();
    await expect(main).not.toContainText("Secret speech");
    await capture("clear");
    expect(errors).toEqual([]);
  });
}

test("keeps a partial seating backup recoverable without rendering or overwriting it", async ({
  page,
}) => {
  const broken = JSON.stringify({
    version: 2,
    hosts: ["Alex"],
    guests: [],
    seating: {
      top_table_capacity: 2,
      table_capacities: [4],
      chosen_plan_id: "saved",
      saved_plans: [
        {
          id: "saved",
          name: "Dinner",
          created_at: "2026-11-10T12:00:00Z",
          allocation: {
            tables: [{}],
            status: "optimal",
            explanations: [],
            unsatisfied_preferences: [],
          },
        },
      ],
    },
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const api = await openOwner(page);
  await page.goto("/wedding-planner/seating");
  await page.getByLabel("Choose a wedding room plan").setInputFiles({
    name: "partial.json",
    mimeType: "application/json",
    buffer: Buffer.from(broken),
  });
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "saved_plans",
  );
  expect(await api.revision()).toBe(0);
  await expect(page.getByText("Saving changes…")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("No plan loaded")).toBeVisible();
  expect(errors).toEqual([]);
});

test("saves across routes and recovers a failed edit without local storage", async ({
  page,
}) => {
  const api = await openOwner(page);
  await page.goto("/wedding-planner/exports");
  await page.getByRole("button", { name: "Use sample plan" }).click();
  await expect(page.getByText(/fictional guests/)).toBeVisible();
  await page.route("**/api/wedding-plans/v1/plan", (route) =>
    route.request().method() === "PUT"
      ? route.abort("failed")
      : route.fallback(),
  );
  await page
    .getByRole("link", { name: "Readiness", exact: true })
    .first()
    .click();
  await page.getByRole("link", { name: "Milestone settings" }).click();
  await page.getByLabel("Milestone name").fill("Two weeks out");
  await expect(page.getByText("Changes not saved")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Download unsaved draft" }),
  ).toBeVisible();
  expect(await api.revision()).toBe(1);
  await page.unroute("**/api/wedding-plans/v1/plan");
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.getByText("Changes not saved")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to readiness" }).click();
  await expect(page.getByText("Two weeks out")).toBeVisible();
  await expect.poll(() => api.revision()).toBe(2);
  await expect(page.getByText("Saving changes…")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Two weeks out")).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("wedding-planner:plan:v2")),
  ).toBeNull();
});

test("starts a blank plan and clears a guest follow-up through its deep link", async ({
  page,
}) => {
  await openOwner(page);
  await page.goto(url);
  await page.getByLabel("First partner").fill("River");
  await page.getByLabel("Second partner").fill("Sam");
  await page.getByRole("button", { name: "Start a new plan" }).click();
  await page.getByRole("link", { name: "Add your first guest" }).click();
  await page.getByLabel("New guest name").fill("Charlie");
  await page.getByRole("button", { name: "Add guest" }).click();
  await page.getByLabel("Wedding RSVP").selectOption("yes");
  await page
    .getByRole("link", { name: "Readiness", exact: true })
    .first()
    .click();
  await page.getByText("Guest follow-up", { exact: true }).click();
  await page.getByRole("link", { name: /Charlie.*Transport/ }).click();
  await page.getByLabel("Transport", { exact: true }).selectOption("arranged");
  await page
    .getByRole("link", { name: "Readiness", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(url);
  await expect(page.getByText("Saving changes…")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Readiness" })).toBeVisible();
  await expect(page.getByText("Guest follow-up", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByText("Guest responses", { exact: true })).toHaveCount(
    0,
  );
});

test("only replaces an edited sample after confirmation", async ({ page }) => {
  const api = await openOwner(page);
  await page.goto("/wedding-planner/exports");
  await page.getByRole("button", { name: "Use sample plan" }).click();
  await page.getByText("Start fresh after exploring the sample").click();
  await page.getByLabel("First partner").fill("River");
  await page.getByLabel("Second partner").fill("Sam");
  const start = page.getByRole("button", { name: "Start a new plan" });
  const original = await api.snapshot();
  page.once("dialog", (dialog) => dialog.dismiss());
  await start.click();
  expect(await api.snapshot()).toEqual(original);
  page.once("dialog", (dialog) => dialog.accept());
  await start.click();
  await expect(start).toHaveCount(0);
  expect((await api.snapshot()).plan).toMatchObject({
    guests: [],
    hosts: ["River", "Sam"],
  });
});

test("resolves imported meal choices and only shows fields available to the couple", async ({
  page,
}) => {
  await openOwner(page, {
    version: 2,
    hosts: ["Sam", "River"],
    guests: [{ id: "a:b", name: "Sandy" }],
    seating: { top_table_capacity: 2, table_capacities: [6] },
    guest_directory: {
      custom_fields: [
        {
          id: "meal",
          label: "Meal choice",
          type: "choice",
          choices: ["A", "B"],
          access: { view: ["couple"], edit: ["couple"] },
        },
        {
          id: "hidden",
          label: "Hidden field",
          type: "text",
          access: { view: [], edit: [] },
        },
      ],
    },
    readiness: {
      active_milestone_id: "dinner",
      milestones: [
        {
          id: "dinner",
          name: "Dinner",
          check_ids: ["guest_metadata"],
          required_guest_fields: ["custom_fields.meal"],
        },
      ],
    },
  });
  await page.goto(url);

  await page.getByText("Required guest details").click();
  await page.getByRole("link", { name: /Sandy.*Missing Meal choice/ }).click();
  await expect(page).toHaveURL(/guests\?guest=a%3Ab$/);
  await page.getByLabel("Meal choice").selectOption("B");
  await expect(page.getByText("Hidden field")).toHaveCount(0);
  await page
    .getByRole("link", { name: "Readiness", exact: true })
    .first()
    .click();
  await expect(page.getByText(/All enabled checks are clear/)).toBeVisible();
  await expect(page.getByText("Saving changes…")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/All enabled checks are clear/)).toBeVisible();
});
