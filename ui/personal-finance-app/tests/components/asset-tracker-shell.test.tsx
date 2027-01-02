import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pathname: "/assettracker" }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));

import AssetTrackerLayout from "@/personal-finance-app/app/assettracker/layout";
import { AssetTrackerLayoutClient } from "@/personal-finance-app/components/asset-tracker-layout-client";
import {
  buildHouseholdAdoptedDecisionForecast,
  useAssetTracker,
} from "@/personal-finance-app/components/asset-tracker-provider";
import { applySetPropertyValueSelection } from "@/personal-finance-app/domain";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib";

function ProviderProbe() {
  const { accounts } = useAssetTracker();
  return <p>{accounts.length} accounts available</p>;
}

function MutationProbe() {
  const { clearData } = useAssetTracker();
  return (
    <button
      type="button"
      onClick={() => {
        void clearData().catch(() => {});
      }}
    >
      Save a change
    </button>
  );
}

function DemoMutationProbe() {
  const { addHouseholdMember } = useAssetTracker();
  return (
    <button
      type="button"
      onClick={() => {
        void addHouseholdMember("Taylor");
      }}
    >
      Personalise household
    </button>
  );
}

function RejectedSalaryProbe() {
  const { saveSalaryRecord } = useAssetTracker();
  return (
    <button
      type="button"
      onClick={() => {
        void saveSalaryRecord({
          replacesRateId: "missing-salary",
          facts: {
            person: "Alex",
            employer: "Example Ltd",
            employmentId: "alex-example",
            currency: "GBP",
            jurisdiction: "England",
            effectiveStart: "2026-01-01",
            payFrequency: "annual",
            amountKind: "annualSalary",
            grossPay: 50_000,
          },
        }).catch(() => {});
      }}
    >
      Save invalid salary
    </button>
  );
}

describe("AssetTrackerLayoutClient", () => {
  beforeEach(() => {
    mocks.pathname = "/assettracker";
    window.localStorage.clear();
  });

  it("loads saved data before showing routed children", async () => {
    render(
      <AssetTrackerLayoutClient>
        <ProviderProbe />
      </AssetTrackerLayoutClient>,
    );

    expect(
      screen.getByRole("status", {
        name: "Loading saved Asset Tracker data",
      }),
    ).toBeVisible();
    expect(screen.queryByText(/accounts available/)).toBeNull();
    expect(await screen.findByText(/accounts available/)).toBeVisible();
  });

  it("mounts the shared client boundary from the route layout", async () => {
    render(
      <AssetTrackerLayout>
        <ProviderProbe />
      </AssetTrackerLayout>,
    );

    expect(await screen.findByText(/accounts available/)).toBeVisible();
  });

  it("builds adopted forecasts from household values in a member view", () => {
    const data = getDemoAssetTrackerData();
    const forecast = buildHouseholdAdoptedDecisionForecast(
      {
        ...data,
        household: {
          ...data.household,
          activeScope: { kind: "member", memberId: "alex" },
        },
      },
      {
        decisionIds: ["single-storey-extension"],
        horizonMonths: 36,
        reserveMonths: 6,
      },
    );

    expect(
      forecast.actions.find(
        ({ sourceDecisionId, kind }) =>
          sourceDecisionId === "single-storey-extension" && kind === "payment",
      )?.amount,
    ).toBe(45_000);
    expect(
      forecast.sourceBalances.find(
        ({ accountId }) => accountId === "nationwide-current",
      )?.balance,
    ).toBe(3_400);
  });

  it("includes estimated payroll in household decision checkpoints", () => {
    const data = getDemoAssetTrackerData();
    const input = {
      decisionIds: ["single-storey-extension"],
      horizonMonths: 36,
      reserveMonths: 6,
    };
    data.ownership.recurringFlows.salary = {
      kind: "personal",
      memberId: "alex",
    };
    data.salaryHistory = [];
    const without = buildHouseholdAdoptedDecisionForecast(data, input);
    data.salaryHistory.push({
      person: "Sam",
      householdMemberId: "sam",
      employer: "Example",
      employmentId: "work",
      grossPay: 30000,
      currency: "GBP",
      jurisdiction: "England",
      amountKind: "annualSalary",
      payFrequency: "annual",
      effectiveStart: "2025-01-01",
      id: "salary",
      source: { kind: "manual" },
      acceptedAt: "2025-01-01T00:00:00Z",
    });
    const withPay = buildHouseholdAdoptedDecisionForecast(data, input);
    // The reserve can be exhausted by the extension. Compare both cash accounts.
    const cash = (forecast: typeof without) =>
      forecast.balanceCheckpoints
        .at(-1)
        ?.accounts.filter((a) =>
          ["marcus-savings", "nationwide-current"].includes(a.accountId),
        )
        .reduce((total, a) => total + a.expectedBalance, 0) ?? 0;
    expect(cash(withPay)).toBeGreaterThan(cash(without));
    expect(withPay.sourceBalances).toEqual(without.sourceBalances);
  });

  it("builds adopted forecasts from the selected property value", () => {
    const data = getDemoAssetTrackerData();
    const recordedData = applySetPropertyValueSelection(data, {
      accountId: "home",
      anchorValuationId: "home-formal-valuation-2024-12",
      valueSelection: {
        mode: "recorded-value",
        valuationId: "home-formal-valuation-2024-12",
      },
    });
    const input = {
      decisionIds: ["single-storey-extension"],
      horizonMonths: 36,
      reserveMonths: 6,
    };
    const automatic = buildHouseholdAdoptedDecisionForecast(data, input);
    const recorded = buildHouseholdAdoptedDecisionForecast(recordedData, input);
    const latestHomeBalance = (
      forecast: ReturnType<typeof buildHouseholdAdoptedDecisionForecast>,
    ) =>
      forecast.balanceCheckpoints
        .flatMap(({ accounts }) => accounts)
        .filter(({ accountId }) => accountId === "home")
        .at(-1)?.expectedBalance;

    expect(latestHomeBalance(automatic)).not.toBe(latestHomeBalance(recorded));
  });

  it("links every application section and marks the current route", () => {
    mocks.pathname = "/assettracker/cash-flow";

    render(
      <AssetTrackerLayoutClient>
        <p>Cash flow page</p>
      </AssetTrackerLayoutClient>,
    );

    const currentLinks = screen.getAllByRole("link", {
      name: "Cash flow",
      current: "page",
    });
    expect(currentLinks).toHaveLength(2);
    expect(
      currentLinks.every(
        (link) => link.getAttribute("href") === "/assettracker/cash-flow",
      ),
    ).toBe(true);
    expect(
      screen.getAllByRole("link", { name: "Overview" })[0],
    ).not.toHaveAttribute("aria-current");
  });

  it("identifies demo data until the household is personalised", async () => {
    const user = userEvent.setup();

    render(
      <AssetTrackerLayoutClient>
        <DemoMutationProbe />
      </AssetTrackerLayoutClient>,
    );

    expect(
      await screen.findByRole("complementary", { name: "Demo data" }),
    ).toHaveTextContent("These example balances and names are fictional");

    expect(screen.getByRole("banner")).toHaveTextContent("Demo mode");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "About" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Personalise household" }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("complementary", { name: "Demo data" }),
      ).toBeNull();
    });
    expect(screen.getByRole("banner")).toHaveTextContent("Demo mode");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  it("reports a browser storage failure and can retry", async () => {
    const user = userEvent.setup();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("Storage disabled");
      });

    render(
      <AssetTrackerLayoutClient>
        <ProviderProbe />
      </AssetTrackerLayoutClient>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved data is unavailable",
    );
    expect(screen.getByText(/Nothing has been changed/)).toBeVisible();

    getItem.mockRestore();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/accounts available/)).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    warning.mockRestore();
  });

  it("replaces routed controls with a recovery state after a save failure", async () => {
    const user = userEvent.setup();
    render(
      <AssetTrackerLayoutClient>
        <MutationProbe />
      </AssetTrackerLayoutClient>,
    );
    const saveButton = await screen.findByRole("button", {
      name: "Save a change",
    });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("Storage full");
      });

    await user.click(saveButton);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not save the last change",
    );
    expect(screen.queryByRole("button", { name: "Save a change" })).toBeNull();

    setItem.mockRestore();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Save a change" }),
    ).toBeVisible();
  });

  it("keeps the page available when a salary command is rejected", async () => {
    const user = userEvent.setup();
    render(
      <AssetTrackerLayoutClient>
        <RejectedSalaryProbe />
      </AssetTrackerLayoutClient>,
    );
    const saveButton = await screen.findByRole("button", {
      name: "Save invalid salary",
    });

    await user.click(saveButton);

    expect(saveButton).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
