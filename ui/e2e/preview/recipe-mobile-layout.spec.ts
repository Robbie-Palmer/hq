import { expect, test } from "./preview-test-helpers";

for (const width of [360, 390]) {
  test(`cook profile keeps recipe activity above mobile navigation at ${width}px`, async ({
    createPreviewSession,
  }, testInfo) => {
    const { page } = await createPreviewSession("user-with-recipes");
    await page.setViewportSize({ width, height: 680 });
    await page.goto("/recipes/cooks");
    await page
      .getByRole("link", { name: /Household owner.*Recently added/i })
      .click();
    const recipe = page.locator(
      'main a[href="/recipes/preview-public-household-flatbread"]',
    );
    await expect(recipe).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Follow(ing)?$/ }),
    ).toBeVisible();
    const nav = page.getByRole("navigation", {
      name: "Primary recipe sections",
    });
    await expect(nav).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await testInfo.attach(`cook-profile-${width}`, {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    const header = page.locator(".recipe-surface > header");
    const back = page.getByRole("link", { name: "All cooks" });
    const headerBottom = await header.evaluate(
      (el) => el.getBoundingClientRect().bottom,
    );
    expect(headerBottom).toBeLessThanOrEqual(60);
    const gap =
      (await back.evaluate((el) => el.getBoundingClientRect().top)) -
      headerBottom;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(20);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const navTop = await nav.evaluate((el) => el.getBoundingClientRect().top);
    expect(
      await recipe.evaluate((el) => el.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(navTop);
    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "instant",
      }),
    );
    expect(
      await page
        .locator(".recipe-surface > footer p")
        .last()
        .evaluate((el) => el.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(navTop);
  });
}
