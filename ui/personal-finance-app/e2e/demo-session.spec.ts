import { expect, test } from "@playwright/test";
import { financeSessionFixture } from "../tests/fixtures/finance-session";

test.afterEach(async ({ page }) => {
  // Finish navigation prefetches before teardown disposes their responses.
  await page.unrouteAll({ behavior: "wait" });
});

test("a server demo survives reload but does not follow Google sign-in", async ({
  page,
  baseURL,
}) => {
  const demo = financeSessionFixture();
  const personal = financeSessionFixture();
  personal.householdId = "30000000-0000-4000-8000-000000000002";
  let signedIn = false;
  const origin = "https://finance.test";
  // Serve the local export on a non-loopback origin to exercise the production client.
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());

    return route.fulfill({
      response: await page.request.get(baseURL + pathname + search),
    });
  });
  await page.route(`${origin}/api/auth/**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const respond = (json: unknown) => route.fulfill({ json });
    if (pathname === "/api/auth/get-session")
      return respond(
        signedIn ? { user: { id: "owner" }, session: { id: "session" } } : null,
      );
    if (pathname === "/api/auth/sign-in/social") {
      const { callbackURL, provider } = request.postDataJSON();
      expect(provider).toBe("google");
      expect(callbackURL).toBe(`${origin}/assettracker/settings`);
      signedIn = true;
      return respond({ redirect: true, url: callbackURL });
    }
    return route.abort();
  });
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const respond = (json: unknown) => route.fulfill({ json });
    if (!signedIn && pathname === "/api/v1/demo-session")
      return respond({ householdId: demo.householdId });
    if (signedIn && pathname === "/api/v1/households")
      return respond({
        households: [
          {
            ...personal.meta,
            householdId: personal.householdId,
            name: "Private",
          },
        ],
      });
    const active = signedIn ? personal : demo;
    const root = `/api/v1/households/${active.householdId}`;
    expect(request.headers()["x-finance-demo"]).toBe(
      signedIn ? undefined : demo.householdId,
    );
    if (pathname === `${root}/projection`) return respond(active.projection);
    if (
      !signedIn &&
      pathname === `${root}/settings` &&
      request.method() === "PUT"
    ) {
      demo.projection.settings.settings.expectedAnnualInflation =
        request.postDataJSON().expectedAnnualInflation;
      return respond({ revision: 2 });
    }
    return route.abort();
  });
  await page.goto(`${origin}/assettracker/settings`);
  const header = page.getByRole("banner");
  await expect(header).toContainText("Demo mode");
  const inflation = page.getByRole("spinbutton", { name: /Inflation/ });
  await inflation.fill("3");
  await inflation.blur();
  await expect(inflation).toHaveValue("3.0");
  await page.reload();
  await expect(inflation).toHaveValue("3.0");
  await header.getByRole("button", { name: "Sign in" }).click();
  await expect(header.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(header).not.toContainText("Demo mode");
  await expect(inflation).toHaveValue("2.5");
});
