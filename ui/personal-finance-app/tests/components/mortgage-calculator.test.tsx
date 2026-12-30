import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/personal-finance-app/components/asset-tracker-provider";
import { MortgageCalculator } from "@/personal-finance-app/components/mortgage-calculator";
import { buildMortgageCalculatorModel } from "@/personal-finance-app/components/mortgage-calculator-model";
import { MortgagePaymentTimeline } from "@/personal-finance-app/components/mortgage-timeline";
import {
  mortgageRateHistory,
  paymentViews,
} from "@/personal-finance-app/components/mortgage-timeline-model";
import {
  type AccountDetailView,
  buildMortgageSchedule,
  calculateMortgageOptions,
} from "@/personal-finance-app/domain";
import { MortgageSchedule } from "../../components/mortgage-schedule";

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
const saveMortgageScenario = vi.fn();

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

describe("MortgageCalculator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saveMortgageScenario.mockResolvedValue(undefined);
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "GBP",
      mortgageScenarios: [],
      saveMortgageScenario,
      housingPlanningPosition: {
        asOfDate: "2026-01-01",
        totalNetWorth: 400_000,
        withdrawalCapital: 50_000,
        homeValue: 300_000,
        mortgageBalance: 100_000,
        homeEquity: 200_000,
        annualNonHousingExpenditure: 24_000,
        annualInvestableIncome: 50_000,
        annualMortgageExpenditureRemoved: 10_000,
        expectedRealReturn: 0.04,
        withdrawalRate: 0.04,
        mortgagePayoffDate: "2036-01-01",
      },
      accountDetails: [
        account({
          id: "home",
          name: "Home",
          assetType: "property",
          latestBalance: 300_000,
        }),
        account({
          id: "mortgage",
          name: "Mortgage",
          assetType: "mortgage",
          latestBalance: -100_000,
          linkedAccountId: "home",
          expectedAnnualReturn: 0.04,
          snapshots: [
            { date: "2021-07-01", balance: -120_000 },
            { date: "2026-01-01", balance: -100_000 },
          ],
          expectedReturnChanges: [{ date: "2028-01-01", rate: 0.06 }],
          mortgageTerms: {
            firstPaymentDate: "2026-02-01",
            remainingTermMonths: 120,
            overpaymentAllowance: { amount: 10_000, chargeRate: 0.05 },
            fees: [{ date: "2028-01-01", amount: 999 }],
            overpayments: [],
            termChanges: [],
          },
        }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("uses household mortgage facts and recalculates deposit comparisons", async () => {
    render(<MortgageCalculator />);

    expect(
      screen.getByRole("img", { name: "Payment breakdown" }),
    ).toBeVisible();
    expect(screen.getByText("Estimated historical interest")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Full range" }));
    expect(
      screen.getByRole("slider", { name: "Repayment timeline start" }),
    ).toHaveAttribute("aria-valuetext", "Aug 2021");
    expect(
      screen.getByRole("slider", { name: "Repayment timeline start" }),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Remaining mortgage" }),
    );
    expect(
      screen.getByRole("img", { name: "Remaining mortgage" }),
    ).toBeVisible();
    expect(
      screen.getByRole("slider", { name: "Repayment timeline start" }),
    ).toHaveAttribute("aria-valuetext", "Jul 2021");
    await userEvent.click(
      screen.getByRole("button", { name: "Mortgage rate" }),
    );
    expect(screen.getByRole("img", { name: "Mortgage rate" })).toBeVisible();
    await userEvent.click(
      screen.getByText("Deposit figures", { selector: "summary" }),
    );
    expect(
      screen.getByRole("table", { name: "Mortgage deposit comparison" }),
    ).toBeVisible();
    expect(screen.getByText("Mortgage and Home at 2026-01-01")).toBeVisible();
    expect(screen.getByText("60.0%", { selector: "td" })).toBeVisible();
    expect(screen.getAllByText("Investments retained").length).toBeGreaterThan(
      0,
    );
    expect(screen.getByLabelText("Property price")).not.toBeVisible();

    await userEvent.click(screen.getByText("Adjust mortgage assumptions"));
    fireEvent.change(screen.getByLabelText("Deposit or equity"), {
      target: { value: "150000" },
    });

    expect(screen.getAllByText("£150,000").length).toBeGreaterThan(0);
  });

  it("treats a single opening rate as a baseline and offers a choice when it changes more than once", () => {
    const original = { date: "2025-01-01", rate: 0.03 };
    const loan = account({
      assetType: "mortgage",
      snapshots: [{ date: "2025-01-01", balance: -100_000 }],
      expectedReturnChanges: [original],
    });
    const timelineProps = {
      schedule: [],
      currency: "GBP" as const,
      modelRateChanges: [],
      recurringFlows: [],
    };
    const { rerender } = render(
      <MortgagePaymentTimeline {...timelineProps} account={loan} />,
    );
    expect(
      screen.queryByText(/Recorded rate change on/),
    ).not.toBeInTheDocument();

    rerender(
      <MortgagePaymentTimeline
        {...timelineProps}
        account={{
          ...loan,
          expectedReturnChanges: [
            original,
            { date: "2025-06-01", rate: 0.05 },
            { date: "2026-06-01", rate: 0.04 },
          ],
        }}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Recorded mortgage rate change" }),
    ).toBeVisible();
    expect(
      screen.getByText(/Recorded rate change on 1 Jun 2026/),
    ).toBeVisible();
  });

  it("edits a future rate once per date and saves only the remaining changes", async () => {
    render(<MortgageCalculator />);
    fireEvent.click(screen.getByText("Adjust mortgage assumptions"));
    fireEvent.click(screen.getByText("Additional rate changes"));
    function enter(date: string, rate: string) {
      fireEvent.change(
        screen.getByLabelText("Additional rate effective date"),
        { target: { value: date } },
      );
      fireEvent.change(screen.getByLabelText("Additional annual rate"), {
        target: { value: rate },
      });
    }
    const add = () => screen.getByRole("button", { name: "Add rate change" });
    enter("2028-01-01", "5");
    expect(add()).toBeDisabled();
    enter("2026-02-01", "5");
    expect(add()).toBeDisabled();
    enter("2030-01-01", "5");
    fireEvent.click(add());
    enter("2030-01-01", "4.5");
    fireEvent.click(screen.getByRole("button", { name: "Update rate" }));
    enter("2029-02-01", "6");
    fireEvent.click(add());
    fireEvent.click(
      screen.getByRole("button", { name: "Remove rate change on 2029-02-01" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Record decision" }),
    );
    expect(saveMortgageScenario).toHaveBeenCalledWith(
      expect.objectContaining({
        assumptions: expect.objectContaining({
          additionalRateChanges: [{ date: "2030-01-01", rate: 0.045 }],
        }),
      }),
    );
  });

  it("rejects a first rate change that would override a listed rate", async () => {
    render(<MortgageCalculator />);
    fireEvent.click(screen.getByText("Adjust mortgage assumptions"));
    fireEvent.click(screen.getByText("Additional rate changes"));
    fireEvent.change(screen.getByLabelText("Additional rate effective date"), {
      target: { value: "2030-01-01" },
    });
    fireEvent.change(screen.getByLabelText("Additional annual rate"), {
      target: { value: "4.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add rate change" }));
    const first = screen.getByLabelText("First rate change (e.g. fix ends)");
    fireEvent.change(first, { target: { value: "2030-01-01" } });
    expect(first).toHaveValue("2028-01-01");
    expect(screen.getByRole("alert")).toHaveTextContent("2030-01-01");
    fireEvent.change(first, { target: { value: "2029-01-01" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Record decision" }),
    );
    expect(saveMortgageScenario).toHaveBeenCalledWith(
      expect.objectContaining({
        assumptions: expect.objectContaining({
          fixedPeriodEnd: "2029-01-01",
          followOnAnnualRate: 0.06,
          additionalRateChanges: [{ date: "2030-01-01", rate: 0.045 }],
        }),
      }),
    );
  });

  it.each([
    ["2026-01-01", "Jan 2026"],
    ["2026-01-31", "Feb 2026"],
  ])(
    "replaces only the instalment paid on %s and keeps interim fees",
    (date, month) => {
      const terms = {
        firstPaymentDate: "2026-01-31",
        remainingTermMonths: 2,
        fees: [{ date: "2026-01-15", amount: 10 }],
        overpayments: [],
        termChanges: [],
        recordedPayments: [{ date, amount: 500 }],
      };
      const mortgage = account({ assetType: "mortgage", mortgageTerms: terms });
      const schedule = buildMortgageSchedule({
        openingBalance: -2000,
        initialAnnualRate: 0,
        accrualStartDate: "2025-12-31",
        terms,
      });
      const props = {
        account: mortgage,
        currency: "GBP" as const,
        schedule,
        modelRateChanges: [],
        recurringFlows: [],
      };
      const [payments] = paymentViews(
        props,
        mortgage,
        mortgageRateHistory(mortgage, schedule, []),
      );
      expect(
        payments?.data.filter((point) => point.date === date),
      ).toHaveLength(1);
      expect(payments?.data).toContainEqual(
        expect.objectContaining({
          date: "2026-01-15",
          amounts: expect.objectContaining({ charges: 10 }),
        }),
      );
      expect(payments?.data.map((point) => point.date)).toEqual(
        date === "2026-01-01"
          ? [date, "2026-01-15", "2026-01-31", "2026-02-28"]
          : ["2026-01-15", date, "2026-02-28"],
      );
      render(<MortgagePaymentTimeline {...props} />);
      expect(screen.getByText(`Forecast from ${month}.`)).toBeVisible();
    },
  );

  it("compares recorded payments and hands off to the first instalment after a fee", () => {
    const context = mockUseAssetTracker();
    const mortgage = account({
      id: "mortgage",
      assetType: "mortgage",
      latestBalance: -100000,
      linkedAccountId: "home",
      snapshots: [{ date: "2025-08-01", balance: -100000 }],
      expectedAnnualReturn: 0.03,
      expectedReturnChanges: [
        { date: "2025-12-01", rate: 0.06 },
        { date: "2026-01-15", rate: 0.05 },
      ],
      mortgageTerms: {
        firstPaymentDate: "2026-02-01",
        remainingTermMonths: 120,
        fees: [],
        termChanges: [],
        overpayments: [],
        recordedPayments: [
          { date: "2025-11-01", amount: 550 },
          { date: "2025-12-01", amount: 740 },
        ],
      },
    });
    const model = buildMortgageCalculatorModel({
      asOfDate: "2026-01-01",
      mortgage,
      property: context.accountDetails[0],
      position: null,
    });
    const { selected } = calculateMortgageOptions({
      ...model.assumptions,
      fixedPeriodEnd: "2026-01-20",
      refinanceFee: 100,
    });
    render(
      <MortgagePaymentTimeline
        account={mortgage}
        currency="GBP"
        schedule={selected.schedule}
        modelRateChanges={[]}
        recurringFlows={[]}
      />,
    );
    expect(screen.getByText("Rate change at the same balance")).toBeVisible();
    expect(screen.getByText(/£740.00 paid 1 Dec 2025/)).toBeVisible();
    expect(screen.getByText(/Forecast from Feb 2026/)).toBeVisible();
    expect(screen.getByText(/Recorded payments use the amount/)).toBeVisible();
  });

  it("uses completed monthly payments in the mortgage currency for the selected share", () => {
    const context = mockUseAssetTracker();
    const payment = {
      id: "loan",
      name: "Loan payment",
      toAccountId: "mortgage",
      currency: "GBP",
      frequency: "monthly",
      amount: 625,
      startDate: "2021-07-01",
      endDate: "2025-11-01",
    } as const;
    mockUseAssetTracker.mockReturnValue({
      ...context,
      household: {
        ...context.household,
        activeScope: { kind: "member", memberId: "sam" },
        members: [{ id: "sam" }, { id: "alex" }],
      },
      recurringFlows: [
        payment,
        { ...payment, id: "annual", frequency: "yearly" },
        { ...payment, id: "other-currency", currency: "USD" },
        {
          ...payment,
          id: "current",
          startDate: "2025-12-01",
          endDate: undefined,
          amount: 795,
        },
      ],
    } as ReturnType<typeof useAssetTracker>);
    render(<MortgageCalculator />);
    expect(screen.getByText(/this person’s share/)).toBeVisible();
    expect(screen.getByText(/Regular historical payments use/)).toBeVisible();
    expect(
      screen.getByText(/saved cash-flow payment is £795 per month/),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Investments retained" }),
    );
    expect(
      screen.getByRole("list", { name: "Investments retained" }),
    ).toBeVisible();
  });

  it("saves a scenario with source facts and a linked decision", async () => {
    render(<MortgageCalculator />);

    fireEvent.change(screen.getByLabelText("Scenario name"), {
      target: { value: "Five-year fix" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Record decision" }),
    );

    expect(saveMortgageScenario).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Five-year fix",
        recordDecision: true,
        source: {
          mortgageAccountId: "mortgage",
          propertyAccountId: "home",
          snapshotDate: "2026-01-01",
        },
      }),
    );
  });

  it("shows the source facts from a loaded scenario", async () => {
    const context = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...context,
      accountDetails: [
        ...context.accountDetails,
        account({ id: "old-home", name: "Previous home" }),
        account({
          id: "old-mortgage",
          name: "Previous mortgage",
          assetType: "mortgage",
          snapshots: [{ date: "2025-06-01", balance: -200000 }],
          mortgageTerms: {
            firstPaymentDate: "2025-07-01",
            remainingTermMonths: 240,
            fees: [],
            overpayments: [],
            termChanges: [],
            recordedPayments: [
              { date: "2025-06-01", amount: 550 },
              { date: "2026-01-01", amount: 1200 },
            ],
          },
        }),
      ],
      mortgageScenarios: [
        {
          id: "previous-home-fix",
          name: "Previous home fix",
          createdAt: "2025-06-01",
          source: {
            mortgageAccountId: "old-mortgage",
            propertyAccountId: "old-home",
            snapshotDate: "2025-06-01",
          },
          assumptions: {
            purchasePrice: 250_000,
            availableFunds: 75_000,
            depositAmount: 50_000,
            initialAnnualRate: 0.04,
            termMonths: 240,
            repaymentType: "repayment",
            firstPaymentDate: "2025-07-01",
            followOnAnnualRate: 0.06,
            refinanceFee: 999,
            purchaseFees: 0,
            taxes: 0,
            transactionCosts: 0,
            monthlyOverpayment: 0,
            overpaymentAllowance: 20_000,
            overpaymentChargeRate: 0.05,
          },
        },
      ],
    } as ReturnType<typeof useAssetTracker>);
    render(<MortgageCalculator />);

    await userEvent.click(
      screen.getByRole("button", { name: "Previous home fix" }),
    );

    expect(
      screen.getByText(/The last recorded payment was £550.00/),
    ).toBeVisible();
    expect(screen.getByText("Payment with unknown split")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Edit mortgage rates" }),
    ).toBeVisible();
    expect(
      screen.getByText("Previous mortgage and Previous home at 2025-06-01"),
    ).toBeVisible();
  });

  it("uses labelled hypothetical assumptions without complete housing facts", () => {
    const model = buildMortgageCalculatorModel({
      asOfDate: "2026-06-15",
      mortgage: undefined,
      property: undefined,
      position: null,
    });

    expect(model.sourceLabel).toBe("Hypothetical mortgage");
    expect(model.source).toEqual({});
    expect(model.assumptions).toEqual(
      expect.objectContaining({
        purchasePrice: 300_000,
        accrualStartDate: "2026-06-15",
        firstPaymentDate: "2026-07-15",
        fixedPeriodEnd: "2031-07-15",
      }),
    );
  });

  it("uses the first payment rate without accruing interest across a stale balance gap", () => {
    const model = buildMortgageCalculatorModel({
      asOfDate: "2026-01-01",
      mortgage: account({
        id: "mortgage",
        assetType: "mortgage",
        latestBalance: -100_000,
        latestSnapshotDate: "2024-11-15",
        expectedAnnualReturn: 0,
        expectedReturnChanges: [
          { date: "2026-01-15", rate: 0.0512 },
          { date: "2031-02-01", rate: 0.065 },
          { date: "2031-06-02", rate: 0.06 },
        ],
        mortgageTerms: {
          firstPaymentDate: "2026-02-01",
          remainingTermMonths: 240,
          fees: [],
          overpayments: [],
          termChanges: [],
        },
      }),
      property: account({
        id: "home",
        assetType: "property",
        latestBalance: 200_000,
      }),
      position: null,
    });

    expect(model.assumptions.initialAnnualRate).toBe(0.0512);
    expect(model.assumptions.fixedPeriodEnd).toBe("2031-02-01");
    expect(model.assumptions.additionalRateChanges).toEqual([
      { date: "2031-06-02", rate: 0.06 },
    ]);
    expect(model.assumptions.accrualStartDate).toBe("2026-01-01");
    const [first, second] = calculateMortgageOptions(model.assumptions).selected
      .schedule;
    expect(first?.principal).toBeGreaterThan(0);
    expect(first?.interest).toBeCloseTo(434.85, 2);
    expect(second?.interest).toBeGreaterThan(420);
  });

  it("uses the rate in force for the first modelled payment", () => {
    const model = buildMortgageCalculatorModel({
      asOfDate: "2026-01-01",
      mortgage: account({
        id: "mortgage",
        assetType: "mortgage",
        latestBalance: -100_000,
        expectedAnnualReturn: 0,
        expectedReturnChanges: [{ date: "2026-01-15", rate: 0.0512 }],
        mortgageTerms: {
          firstPaymentDate: "2026-02-01",
          remainingTermMonths: 240,
          fees: [],
          overpayments: [],
          termChanges: [],
        },
      }),
      property: account({
        id: "home",
        assetType: "property",
        latestBalance: 200_000,
      }),
      position: null,
    });

    expect(model.assumptions.initialAnnualRate).toBe(0.0512);
    expect(model.assumptions.fixedPeriodEnd).toBeUndefined();
  });

  it("points an imported mortgage at the missing account terms", () => {
    const context = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...context,
      accountDetails: context.accountDetails.map((item) =>
        item.id === "mortgage" ? { ...item, mortgageTerms: undefined } : item,
      ),
    } as ReturnType<typeof useAssetTracker>);

    render(<MortgageCalculator />);

    expect(screen.getByText("Finish setting up Mortgage")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Enter mortgage terms" }),
    ).toHaveAttribute("href", "/assettracker/accounts?account=mortgage");
  });

  it("does not present a zero-rate repayment as a real payment", () => {
    const context = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...context,
      accountDetails: context.accountDetails.map((item) =>
        item.id === "mortgage"
          ? { ...item, expectedAnnualReturn: 0, expectedReturnChanges: [] }
          : item,
      ),
    } as ReturnType<typeof useAssetTracker>);

    render(<MortgageCalculator />);

    expect(
      screen.getByText("Add Mortgage's current interest rate"),
    ).toBeVisible();
    expect(screen.getAllByText("Rate needed").length).toBeGreaterThan(0);
    expect(screen.queryByText("Rate stress")).not.toBeInTheDocument();
  });

  it("keeps required assumptions valid while inputs are cleared", async () => {
    render(<MortgageCalculator />);
    await userEvent.click(screen.getByText("Adjust mortgage assumptions"));

    fireEvent.change(screen.getByLabelText("Property price"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("First payment"), {
      target: { value: "" },
    });

    expect(
      screen.getByRole("region", { name: "LTV comparison" }),
    ).toBeVisible();
  });
});

it("shows mid-month charges alongside all twelve instalments in the account schedule", () => {
  const mortgage = account({
    assetType: "mortgage",
    latestBalance: -1300,
    latestSnapshotDate: "2099-01-01",
    mortgageTerms: {
      firstPaymentDate: "2099-02-01",
      remainingTermMonths: 13,
      termChanges: [],
      fees: [{ date: "2099-02-15", amount: 10 }],
      overpayments: [],
    },
  });
  render(<MortgageSchedule account={mortgage} />);
  expect(screen.getByText("2099-02-15")).toBeVisible();
  expect(screen.getByText("2100-01-01")).toBeVisible();
  expect(screen.getByText("£1,210.00")).toBeVisible();
  expect(screen.getAllByRole("row")).toHaveLength(14);
});

it("hides the schedule when the mortgage has no terms or no future charges", () => {
  const view = render(<MortgageSchedule account={account({})} />);
  expect(view.container).toBeEmptyDOMElement();
  view.rerender(
    <MortgageSchedule
      account={account({
        assetType: "mortgage",
        latestBalance: -100,
        latestSnapshotDate: "2000-01-01",
        mortgageTerms: {
          firstPaymentDate: "2000-02-01",
          remainingTermMonths: 1,
          fees: [],
          overpayments: [],
          termChanges: [],
        },
      })}
    />,
  );
  expect(view.container).toBeEmptyDOMElement();
});
