import { expect, test } from "@playwright/test";

const key = "wedding-planner:plan:v2";
const url = "/wedding-planner/readiness";

for (const width of [360, 1280]) {
  test(`readiness overview at ${width}px`, async ({ page }, testInfo) => {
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
    await page.reload();
    await expect(main.getByRole("heading", { name: "Tables" })).toBeVisible();
    await page.evaluate((key) => {
      const plan = JSON.parse(localStorage.getItem(key) ?? "{}");
      plan.readiness.milestones[0].check_ids = ["guest_metadata"];
      plan.readiness.milestones[0].required_guest_fields = [];
      plan.guests[0].private_notes = ["Secret speech"];
      localStorage.setItem(key, JSON.stringify(plan));
    }, key);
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
  await page.goto(url);
  await page.evaluate(({ key, broken }) => localStorage.setItem(key, broken), {
    key,
    broken,
  });
  await page.goto("/wedding-planner/seating");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "saved_plans",
  );
  await expect(
    page.getByRole("button", { name: "Use sample plan" }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Download original browser copy" }),
  ).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
    broken,
  );
  expect(errors).toEqual([]);
});

test("copies on request, edits across routes, resumes the server revision and returns to the unchanged browser plan", async ({
  page,
}) => {
  let revision = 0;
  let offline = true;
  let saved: unknown;
  const id = "82165b61-f696-4139-a84e-b434272b03a7";
  await page.route("**/api/wedding-plans/v1/plan", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      expect(revision).toBe(0);
      expect(req.postDataJSON().expectedEmail).toBe("owner@example.test");
      saved = req.postDataJSON().plan;
      revision = 1;
    }
    if (req.method() === "PUT") {
      if (offline) return route.fulfill({ status: 503, json: {} });
      const body = req.postDataJSON();
      expect(body.expectedRevision).toBe(revision);
      expect(body.id).toBe(id);
      saved = body.plan;
      revision += 1;
    }
    if (!revision)
      return route.fulfill({
        status: 404,
        json: {
          error: { code: "plan_missing" },
          ownerEmail: "owner@example.test",
        },
      });
    await route.fulfill({
      status: req.method() === "POST" ? 201 : 200,
      json: { id, plan: saved, revision, updatedAt: new Date().toISOString() },
    });
  });
  await page.goto("/wedding-planner/exports?demo=1");
  await page.getByRole("button", { name: "Check server" }).click();
  const copy = page.getByRole("button", {
    name: "Copy to owner@example.test and open",
  });
  await expect(copy).toBeVisible();
  const original = await page.evaluate((key) => localStorage.getItem(key), key);
  expect(revision).toBe(0);
  await copy.click();
  await expect(
    page.getByText("Editing the server plan", { exact: true }),
  ).toBeVisible();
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
  expect(revision).toBe(1);
  offline = false;
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.getByText("Changes not saved")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to readiness" }).click();
  await expect(page.getByText("Two weeks out")).toBeVisible();
  await expect.poll(() => revision).toBe(2);
  await page.reload();
  await expect(page.getByText("Two weeks out")).toBeVisible();
  await page
    .getByRole("link", { name: "Exports", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Return to browser copy" }).click();
  await expect(page.getByText("Browser plan", { exact: true })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
    original,
  );
  await page.getByRole("button", { name: "Check server" }).click();
  await expect(
    page.getByRole("button", { name: /Open server plan/ }),
  ).toBeVisible();
  await expect(copy).toHaveCount(0);
});

test("starts a blank plan and clears a guest follow-up through its deep link", async ({
  page,
}) => {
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
  await page.goto("/wedding-planner/exports?demo=1");
  await page.getByText("Start fresh after exploring the sample").click();
  await page.getByLabel("First partner").fill("River");
  await page.getByLabel("Second partner").fill("Sam");
  const start = page.getByRole("button", { name: "Start a new plan" });
  const original = await page.evaluate((key) => localStorage.getItem(key), key);
  page.once("dialog", (dialog) => dialog.dismiss());
  await start.click();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
    original,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await start.click();
  await expect(start).toHaveCount(0);
  expect(
    await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "{}"),
      key,
    ),
  ).toMatchObject({
    guests: [],
    hosts: ["River", "Sam"],
  });
});

test("resolves imported meal choices and only shows fields available to the couple", async ({
  page,
}) => {
  await page.goto(url);
  await page.evaluate(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({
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
        }),
      ),
    key,
  );
  await page.reload();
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
  await page.reload();
  await expect(page.getByText(/All enabled checks are clear/)).toBeVisible();
});
