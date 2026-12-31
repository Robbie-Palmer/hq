// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://thelongsum.com/assettracker/accounts?tab=history"}

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AssetTrackerLayoutClient } from "../../components/asset-tracker-layout-client";
import { useAssetTracker } from "../../components/asset-tracker-provider";
import { financeSessionFixture as fixture } from "../fixtures/finance-session";

const auth = vi.hoisted(() => ({ social: vi.fn(), signOut: vi.fn() }));
vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({ signIn: auth, signOut: auth.signOut }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/assettracker/accounts",
}));
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function Household() {
  const id = useAssetTracker((state) => state.household.id);
  const { inflation, setInflation } = useAssetTracker();
  return (
    <>
      <p>{id}</p>
      <button type="button" onClick={() => void setInflation(0.03)}>
        Inflation {inflation}
      </button>
    </>
  );
}

it("starts Google sign-in on the current route and allows retry after failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null)),
  );
  auth.social.mockResolvedValue({ error: { message: "Failed" } });
  render(
    <AssetTrackerLayoutClient>
      <Household />
    </AssetTrackerLayoutClient>,
  );
  const button = await screen.findByRole("button", { name: "Sign in" });
  await userEvent.setup().click(button);
  expect(auth.social).toHaveBeenCalledWith({
    provider: "google",
    callbackURL: window.location.href,
    errorCallbackURL: window.location.href,
  });
  expect(await screen.findByText(/Couldn’t sign in/)).toBeVisible();
  expect(button).toBeEnabled();
});

it("saves demo edits on the server and switches to a separate private household on sign-in", async () => {
  const { projection, householdId } = fixture();
  const privateId = "30000000-0000-4000-8000-000000000002";
  let signedIn = false;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/finance/auth/get-session")
      return Response.json(
        signedIn ? { session: { id: "s" }, user: { id: "u" } } : null,
      );
    const selected = new Headers(init?.headers).get("x-finance-demo");
    if (url === "/api/finance/v1/demo-session") {
      expect(signedIn).toBe(false);
      expect(init?.method).toBe("POST");
      return Response.json({ householdId });
    }
    expect(selected).toBe(signedIn ? null : householdId);
    switch (url) {
      case "/api/finance/v1/households":
        expect(signedIn).toBe(true);
        return Response.json({
          households: [
            { ...fixture().meta, householdId: privateId, name: "Private" },
          ],
        });
      case `/api/finance/v1/households/${privateId}/projection`:
        return Response.json(fixture().projection);
      case `/api/finance/v1/households/${householdId}/projection`:
        return Response.json(projection);
      case `/api/finance/v1/households/${householdId}/settings`:
        expect(init?.method).toBe("PUT");
        projection.settings.settings.expectedAnnualInflation = JSON.parse(
          String(init?.body),
        ).expectedAnnualInflation;
        return Response.json({ revision: 2 });
    }
    throw new Error("Unexpected workspace request");
  });
  vi.stubGlobal("fetch", fetcher);
  auth.social.mockImplementation(async () => {
    signedIn = true;
    return { data: { url: "https://accounts.google.com" } };
  });
  const user = userEvent.setup();
  const app = (
    <AssetTrackerLayoutClient>
      <Household />
    </AssetTrackerLayoutClient>
  );
  const demo = render(app);
  expect(await screen.findByText(householdId)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Inflation 0.025" }));
  expect(await screen.findByText("Inflation 0.03")).toBeVisible();
  expect(screen.getByText("Demo mode")).toBeVisible();
  expect(screen.getByText(/24-hour session/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  demo.unmount();
  render(app);
  expect(await screen.findByText(privateId)).toBeVisible();
  expect(screen.getByText("Inflation 0.025")).toBeVisible();
  expect(screen.queryByText("Demo mode")).toBeNull();
  expect(localStorage.length).toBe(0);
});

it("loads the signed-in household without touching the browser demo", async () => {
  const { projection, householdId, meta } = fixture();
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/finance/auth/get-session")
      return Response.json({
        user: { id: "user" },
        session: { id: "session" },
      });
    if (url === "/api/finance/v1/households")
      return Response.json({
        households: [{ ...meta, householdId, name: "Private" }],
      });
    if (url === `/api/finance/v1/households/${householdId}/projection`)
      return Response.json(projection);
    if (
      url === `/api/finance/v1/households/${householdId}/settings` &&
      init?.method === "PUT"
    ) {
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({
        expectedRevision: 1,
        expectedAnnualInflation: 0.03,
      });
      projection.settings.settings.expectedAnnualInflation =
        body.expectedAnnualInflation;
      return Response.json({ revision: 2 });
    }
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetcher);
  localStorage.setItem("assettracker:data:v1", "untouched");
  render(
    <AssetTrackerLayoutClient>
      <Household />
    </AssetTrackerLayoutClient>,
  );
  expect(await screen.findByText(householdId)).toBeVisible();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
  expect(screen.queryByText("Demo mode")).toBeNull();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Inflation 0.025" }));
  expect(
    await screen.findByRole("button", { name: "Inflation 0.03" }),
  ).toBeVisible();
  auth.signOut.mockResolvedValue({ error: { message: "Offline" } });
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn’t sign out",
  );
  expect(localStorage.getItem("assettracker:data:v1")).toBe("untouched");
});
