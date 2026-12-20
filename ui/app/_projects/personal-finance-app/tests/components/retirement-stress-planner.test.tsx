import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { RetirementStressPlanner } from "@/app/_projects/personal-finance-app/components/retirement-stress-planner";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({ useAssetTracker: vi.fn() }),
);

const mockUseAssetTracker = vi.mocked(useAssetTracker);

function account(
  overrides: Partial<AccountDetailView> &
    Pick<AccountDetailView, "id" | "name">,
): AccountDetailView {
  const { id, name, ...rest } = overrides;
  return {
    id,
    name,
    provider: "Provider",
    currency: "GBP",
    assetType: "stocks",
    taxWrapper: "isa",
    expectedAnnualReturn: 0.05,
    isOpen: true,
    latestBalance: 300_000,
    latestSnapshotDate: "2026-10-01",
    cagr: null,
    createdAt: "2020-01-01",
    snapshots: [],
    capitalFlows: [],
    netContributed: null,
    gainLoss: null,
    ...rest,
  };
}

describe("RetirementStressPlanner", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [
        account({ id: "isa", name: "Stocks ISA" }),
        account({
          id: "pension",
          name: "Workplace pension",
          taxWrapper: "pension",
          liquidity: "illiquid",
          latestBalance: 200_000,
        }),
      ],
      baseCurrency: "GBP",
      spendingBaselines: [],
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("explains estimated Lifetime ISA access and missing or disabled withdrawals", () => {
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [
        account({
          id: "a",
          name: "Known",
          taxWrapper: "lifetime-isa",
          lifetimeIsaAccessDate: "2040-07-01",
        }),
        account({
          id: "b",
          name: "Shared",
          taxWrapper: "lifetime-isa",
          assetType: "cash",
        }),
        account({
          id: "c",
          name: "Locked",
          latestBalance: null,
          taxWrapper: "lifetime-isa",
          accessPolicy: {
            canFundOrdinarySpending: false,
            accessDelayMonths: 0,
            withdrawalFeeRate: 0,
          },
        }),
      ],
      baseCurrency: "GBP",
      spendingBaselines: [],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(screen.getByText(/current net balance of £600,000/)).toBeVisible();
    expect(screen.getByText(/Estimated access from 2040-07-01/)).toBeVisible();
    expect(screen.getByText(/sole owner and their birth month/)).toBeVisible();
    expect(screen.getByText(/disabled by the saved policy/)).toBeVisible();
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it("shows fixed-horizon ranges, stress attribution, and retirement choices", () => {
    render(<RetirementStressPlanner />);

    expect(
      screen.getByRole("heading", { name: "Retirement stress ranges" }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement stress outcomes at 10, 15, 20, and 30 years",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement stress effects at 20 years",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement work choices at 10, 15, and 20 years",
      }),
    ).toHaveTextContent("Stay in work");
    expect(
      screen.getByRole("table", {
        name: "Retirement work choices at 10, 15, and 20 years",
      }),
    ).toHaveTextContent("Reduce earned income to 50%");
    expect(
      screen.getByLabelText("Severe downside annual return, %"),
    ).toHaveValue(3);
    expect(screen.getByLabelText("Central annual return, %")).toHaveValue(6.5);
    expect(screen.getByLabelText("Optimistic annual return, %")).toHaveValue(9);
    expect(
      screen.getByText(/Default returns assume a 100% equity portfolio/),
    ).toBeVisible();
  });

  it("persists named assumptions and keeps every changed value visible", async () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(screen.getByLabelText("Severe downside name"), {
      target: { value: "Long downturn" },
    });
    fireEvent.change(screen.getByLabelText("Central inflation, %"), {
      target: { value: "3.2" },
    });
    fireEvent.change(screen.getByLabelText("Reduced-work net income, %"), {
      target: { value: "40" },
    });

    expect(screen.getByDisplayValue("Long downturn")).toBeVisible();
    expect(screen.getByLabelText("Central inflation, %")).toHaveValue(3.2);
    expect(screen.getAllByText("Reduce earned income to 40%")).toHaveLength(3);
    await waitFor(() => {
      const saved = window.localStorage.getItem(
        "assettracker:retirement-stress-planner:v2",
      );
      const parsed = JSON.parse(saved ?? "{}");
      expect(parsed.lowerIncomeRate).toBe(0.4);
      expect(parsed.assumptionSets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "Long downturn" }),
          expect.objectContaining({
            id: "central",
            annualInflation: 0.032,
          }),
        ]),
      );
    });
  });

  it("shows invalid deterministic assumptions instead of false precision", () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(
      screen.getByLabelText("Severe downside longevity horizon, years"),
      { target: { value: "20" } },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Longevity horizons must be whole years of at least 30",
    );
  });

  it("blocks an unsupported home-equity release before showing results", () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(screen.getByLabelText("Housing strategy"), {
      target: { value: "release-equity" },
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Releasing home equity needs a valued property and a withdrawal account",
    );
    expect(
      screen.queryByRole("table", {
        name: "Retirement stress outcomes at 10, 15, 20, and 30 years",
      }),
    ).not.toBeInTheDocument();
  });
});
