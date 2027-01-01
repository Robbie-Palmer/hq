import { expect, type Page } from "@playwright/test";
import { mockOwnerApi } from "./owner-api";

export async function checkWeddingHistory(page: Page) {
  await mockOwnerApi(page);
  await page.goto("/wedding-planner");
  await expect(page).toHaveURL("/wedding-planner/readiness");
  await page.getByRole("button", { name: "Use sample plan" }).click();
  await expect(page.getByRole("heading", { name: "Readiness" })).toBeVisible();

  await page.getByRole("link", { name: "Guests", exact: true }).first().click();
  await expect(page).toHaveURL("/wedding-planner/guests");
  await expect(page.getByRole("heading", { name: "Guests" })).toBeVisible();

  await page.getByRole("button", { name: /Casey Brooks.*Staying/ }).click();
  await expect(page).toHaveURL("/wedding-planner/guests?guest=casey");
  await page.reload();
  await expect(
    page.locator(".guest-detail").getByText("Casey Brooks", { exact: true }),
  ).toBeVisible();

  await page
    .getByRole("link", { name: "Accommodation", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL("/wedding-planner/accommodation");
  await page.goBack();
  await expect(page).toHaveURL("/wedding-planner/guests?guest=casey");
  await expect(
    page.locator(".guest-detail").getByText("Casey Brooks", { exact: true }),
  ).toBeVisible();
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Who shares a bed?" }),
  ).toBeVisible();
}

export async function checkWeddingKeyboardNavigation(page: Page) {
  await mockOwnerApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wedding-planner/readiness");
  await page.getByRole("button", { name: "Use sample plan" }).click();
  await expect(page.getByRole("heading", { name: "Readiness" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);

  await page.getByText("Sections", { exact: true }).click();
  const music = page.getByRole("link", { name: "Music", exact: true }).first();
  await music.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/wedding-planner/music");
  await expect(page.getByRole("heading", { name: "Music" })).toBeVisible();
}
