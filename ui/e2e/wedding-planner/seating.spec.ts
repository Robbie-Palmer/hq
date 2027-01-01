import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const key = "wedding-planner:plan:v2";
const overview = "/wedding-planner/readiness";

test("opens a minimal v2 plan, preserves a seat lock and exports the saved allocation after refresh", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(overview);
  await page.evaluate(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 2,
          hosts: ["Sam", "Robin"],
          guests: [
            { id: "jo", name: "Jo Guest", attendance: "yes" },
            { id: "kim", name: "Kim Guest", attendance: "yes" },
          ],
          seating: {
            top_table_capacity: 2,
            table_capacities: [4],
            locked_assignments: { jo: { table_id: "table-1", seat_index: 2 } },
          },
        }),
      ),
    key,
  );
  await page.reload();
  await page
    .getByRole("link", { name: "Seating", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Calculate tables", exact: true })
    .click();
  await page.getByText("Move or lock guests", { exact: true }).click();
  await expect(page.getByLabel("Jo Guest assigned seat")).toHaveValue("2");
  await page
    .getByRole("button", { name: "Lock table", exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Unlock table", exact: true }).click();
  await page.getByText("Save or send the plan", { exact: true }).click();
  await page.getByLabel("Saved seating plan name").fill("Dinner");
  await page.getByRole("button", { name: "Save alternative" }).click();
  await expect(page.getByRole("button", { name: "Chosen plan" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Open saved plan · Dinner" }).click();
  await page.getByText("Save or send the plan", { exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Venue CSV" }).click();
  const csv = await readFile(await (await download).path(), "utf8");
  expect(csv).toContain("3,Jo Guest");
  expect(csv).toContain("Kim Guest");
  // The current room may have more tables than an earlier saved arrangement.
  await page.evaluate((key) => {
    const plan = JSON.parse(localStorage.getItem(key) ?? "{}");
    plan.seating.table_capacities.push(4);
    plan.seating.locked_assignments.jo = { table_id: "table-2" };
    localStorage.setItem(key, JSON.stringify(plan));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Open saved plan · Dinner" }).click();
  await page.getByText("Move or lock guests", { exact: true }).click();
  await expect(page.getByText(/outside this saved plan/)).toBeVisible();
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByLabel("Jo Guest assigned table")).toHaveValue(
    "table-1",
  );
  expect(errors).toEqual([]);
});
