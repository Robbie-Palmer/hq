import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/personal-finance-app/components/asset-tracker-provider";
import { MortgageInvestmentComparison } from "@/personal-finance-app/components/mortgage-investment-comparison";
import { buildMortgageInvestmentModel } from "@/personal-finance-app/components/mortgage-investment-model";
import { MortgageInvestmentSensitivityChart } from "@/personal-finance-app/components/mortgage-investment-sensitivity";
import {
  housePriceIndexArchive,
  propertyIndexHistories,
} from "@/personal-finance-app/content/propertyIndexHistory";
import {
  type AccountDetailView,
  buildPropertyValueHistoryViews,
} from "@/personal-finance-app/domain";
import { fillFields } from "./fill-fields";

vi.mock("@/personal-finance-app/components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));

const mockUseAssetTracker = vi.mocked(useAssetTracker);

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

function account(overrides: Partial<AccountDetailView>): AccountDetailView {
  return {
    id: "account",
    name: "Account",
    provider: "Provider",
    currency: "GBP",
    assetType: "cash",
    expectedAnnualReturn: 0,
    isOpen: true,
    latestBalance: 0,
    latestSnapshotDate: "2026-01-01",
    cagr: null,
    createdAt: "2020-01-01",
    snapshots: [],
    capitalFlows: [],
    netContributed: null,
    gainLoss: null,
    ...overrides,
  };
}

function mockTracker(accountDetails: AccountDetailView[] = []): void {
  const propertyValue = buildPropertyValueHistoryViews(
    propertyIndexHistories,
    housePriceIndexArchive,
  )[0]?.selectedValue;
  mockUseAssetTracker.mockReturnValue({
    accountDetails,
    baseCurrency: "GBP",
    housingPlanningPosition: {
      asOfDate: "2026-01-01",
      totalNetWorth: 500_000,
      withdrawalCapital: 100_000,
      homeValue: 300_000,
      homeValueRange: { lower: 280_000, upper: 320_000 },
      propertyValueRanges: {
        home: { lower: 280_000, upper: 320_000 },
      },
      mortgageBalance: 100_000,
      homeEquity: 200_000,
      homeEquityRange: { lower: 180_000, upper: 220_000 },
      valuationBasis: propertyValue == null ? [] : [propertyValue],
      annualNonHousingExpenditure: 24_000,
      annualInvestableIncome: 54_000,
      annualMortgageExpenditureRemoved: 12_000,
      expectedRealReturn: 0.04,
      withdrawalRate: 0.04,
      mortgagePayoffDate: "2036-01-01",
    },
  } as unknown as ReturnType<typeof useAssetTracker>);
}

function decisionAccounts(withAllowance = true): AccountDetailView[] {
  return [
    account({
      id: "home",
      name: "Home",
      assetType: "property",
      expectedAnnualReturn: 0.02,
      latestBalance: 300_000,
    }),
    account({
      id: "mortgage",
      name: "Mortgage",
      assetType: "mortgage",
      expectedAnnualReturn: 0.04,
      expectedReturnChanges: [{ date: "2026-05-01", rate: 0.06 }],
      latestBalance: -100_000,
      linkedAccountId: "home",
      mortgageTerms: {
        firstPaymentDate: "2026-02-01",
        remainingTermMonths: 12,
        fees: [],
        overpayments: [],
        termChanges: [],
        ...(withAllowance
          ? {
              overpaymentAllowance: {
                amount: 10_000,
                chargeRate: 0.05,
              },
            }
          : {}),
      },
    }),
  ];
}

it("distinguishes an investing lead, a tie, an overpayment lead and missing data", () => {
  render(
    <MortgageInvestmentSensitivityChart
      mortgageRates={[0.04]}
      investmentReturns={[0.05, 0.04, 0.03, 0.02]}
      sensitivity={[
        {
          mortgageRate: 0.04,
          investmentReturn: 0.05,
          investNetWorthAdvantage: 125,
        },
        {
          mortgageRate: 0.04,
          investmentReturn: 0.04,
          investNetWorthAdvantage: 0,
        },
        {
          mortgageRate: 0.04,
          investmentReturn: 0.03,
          investNetWorthAdvantage: -75,
        },
      ]}
      money={String}
      percent={(rate) => `${rate * 100}%`}
    />,
  );

  expect(screen.getByText("Investing leads (+)")).toBeVisible();
  expect(screen.getByText("Overpaying leads (−)")).toBeVisible();
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "+125",
    "0",
    "-75",
    "—",
  ]);
});

describe("MortgageInvestmentComparison", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("links to missing mortgage and property details", () => {
    mockTracker();

    render(<MortgageInvestmentComparison />);

    expect(
      screen.getByRole("link", { name: "Check mortgage details" }),
    ).toHaveAttribute("href", "/assettracker/accounts");
  });

  it("applies edited assumptions to the timeline and the cost of overpaying", async () => {
    mockTracker(decisionAccounts(false));
    render(<MortgageInvestmentComparison />);

    expect(screen.getByRole("img", { name: "Net worth" })).toBeVisible();
    expect(
      screen.getByRole("slider", { name: "Strategy over time end" }),
    ).toBeVisible();
    expect(
      screen.getByText("Property value used in this comparison"),
    ).toBeVisible();
    await userEvent.click(
      screen.getByText("Property value used in this comparison"),
    );
    expect(
      screen.getByText(
        /future property growth remain separate, editable assumptions/,
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("Capital available now")).not.toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Detailed mortgage strategy results",
      }),
    ).not.toBeVisible();

    await userEvent.click(screen.getByText("Adjust assumptions"));

    expect(screen.getByLabelText("Penalty-free overpayment")).toHaveValue(
      10_000,
    );
    expect(screen.getByLabelText("Charge above allowance")).toHaveValue(1);

    expect(screen.getByText("Retain debt and invest leads")).toBeVisible();
    const edits = {
      "Comparison horizon, months": 6,
      "Capital available now": 18180,
      "Monthly surplus": 750,
      "Annual return": 0,
      "Stress range": 12,
      "Stress multiple": 2,
      "Annual fee": 0.4,
      "Tax on gains": 20,
      "Penalty-free overpayment": 12000,
      "Charge above allowance": 3,
    };
    fillFields(edits);
    for (const [label, value] of Object.entries(edits)) {
      expect(
        screen.getByLabelText<HTMLInputElement>(label).valueAsNumber,
      ).toBeCloseTo(value);
    }
    expect(screen.getByText("At 6 months")).toBeVisible();
    expect(screen.getAllByText("Overpay mortgage leads")).toHaveLength(2);
    await userEvent.click(
      screen.getByRole("button", { name: "Liquid assets" }),
    );
    expect(screen.getByRole("img", { name: "Liquid assets" })).toBeVisible();
    await userEvent.click(screen.getByText("All calculated measures"));
    const table = within(
      screen.getByRole("table", {
        name: "Detailed mortgage strategy results",
      }),
    );
    expect(
      table.getByRole("rowheader", { name: "Retain debt and invest" }),
    ).toBeVisible();
    expect(
      table.getByRole("columnheader", { name: "Drawdown exposure" }),
    ).toBeVisible();
    // £18,180 covers £18,000 of principal and 3% on the £6,000 above the allowance.
    const row = table.getByRole("row", { name: /Overpay mortgage/ });
    expect(within(row).getByRole("cell", { name: "£180" })).toBeVisible();
  });

  it("uses the linked property's range when the position has multiple homes", () => {
    const [property, mortgage] = decisionAccounts();
    const model = buildMortgageInvestmentModel({
      editedAssumptions: null,
      mortgage,
      property,
      position: {
        asOfDate: "2026-01-01",
        totalNetWorth: 800_000,
        withdrawalCapital: 100_000,
        homeValue: 500_000,
        homeValueRange: { lower: 450_000, upper: 550_000 },
        propertyValueRanges: {
          home: { lower: 280_000, upper: 320_000 },
          rental: { lower: 170_000, upper: 230_000 },
        },
        mortgageBalance: 100_000,
        homeEquity: 400_000,
        annualNonHousingExpenditure: 24_000,
        annualInvestableIncome: 54_000,
        annualMortgageExpenditureRemoved: 12_000,
        expectedRealReturn: 0.04,
        withdrawalRate: 0.04,
        mortgagePayoffDate: "2036-01-01",
      },
    });

    expect(model?.assumptions.overpaymentChargeRate).toBe(0.05);
    expect(model?.valuationSensitivity.lower.input.propertyValue).toBe(280_000);
    expect(model?.valuationSensitivity.upper.input.propertyValue).toBe(320_000);
  });
});
