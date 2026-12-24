import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createLocalAssetTrackerApi } from "../../api/assettracker";
import { AssetTrackerProvider } from "../../components/asset-tracker-provider";
import { VanguardStatement } from "../../components/vanguard-statement";
import { statement } from "../fixtures/vanguard";

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

it("saves a reviewed statement to a user-created ISA through the real account views", async () => {
  const api = createLocalAssetTrackerApi(window.localStorage);
  await api.clear();
  const account = {
    name: "Investments",
    provider: "Example",
    currency: "GBP",
    assetType: "stocks",
    expectedAnnualReturn: 0.05,
    openingDate: "2025-01-01",
    taxWrapper: "isa",
  } as const;
  const { accounts } = await api.createAccount(account);
  await api.createAccount({ ...account, name: "USD ISA", currency: "USD" });
  await api.createAccount({ ...account, name: "Other", taxWrapper: undefined });
  vi.stubGlobal("navigator", {
    locks: {
      request: (_key: string, commit: () => unknown) =>
        Promise.resolve().then(commit),
    },
  });

  render(
    <AssetTrackerProvider>
      <VanguardStatement />
    </AssetTrackerProvider>,
  );
  fireEvent.click(screen.getByText(/Vanguard statements/));
  fireEvent.change(screen.getByLabelText("Vanguard document"), {
    target: { value: statement },
  });
  fireEvent.click(screen.getByText("Check Vanguard records"));
  const destination = await screen.findByLabelText("Destination for ISA");
  expect(destination.querySelectorAll("option")).toHaveLength(2);
  expect(destination).toHaveTextContent("Investments · Example");
  expect(screen.getByText(/set the tax wrapper/)).toHaveTextContent("Pension");
  fireEvent.change(destination, { target: { value: accounts[0]?.id } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Save ISA balance"));
  expect(
    await screen.findByText(/Already recorded for 2026-03-31/),
  ).toBeVisible();
  expect((await api.load()).data.snapshots).toEqual([
    { accountId: accounts[0]?.id, date: "2026-03-31", balance: 50.51 },
  ]);
});
