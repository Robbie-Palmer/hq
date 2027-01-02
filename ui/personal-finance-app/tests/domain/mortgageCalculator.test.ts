import { describe, expect, it } from "vitest";
import {
  calculateMortgageOptions,
  type MortgageCalculatorAssumptions,
} from "@/personal-finance-app/domain";

function assumptions(
  overrides: Partial<MortgageCalculatorAssumptions> = {},
): MortgageCalculatorAssumptions {
  return {
    purchasePrice: 300_000,
    availableFunds: 100_000,
    depositAmount: 60_000,
    initialAnnualRate: 0.04,
    termMonths: 240,
    repaymentType: "repayment",
    accrualStartDate: "2026-01-15",
    firstPaymentDate: "2026-02-01",
    fixedPeriodEnd: "2028-02-01",
    followOnAnnualRate: 0.06,
    refinanceFee: 999,
    purchaseFees: 1_000,
    taxes: 2_000,
    transactionCosts: 3_000,
    monthlyOverpayment: 0,
    overpaymentAllowance: 10_000,
    overpaymentChargeRate: 0.05,
    ...overrides,
  };
}

describe("calculateMortgageOptions", () => {
  it("compares deposit amount, percentage, liquidity, repayment, and interest", () => {
    const result = calculateMortgageOptions(assumptions());

    expect(result.depositOptions).toHaveLength(4);
    expect(result.selected).toMatchObject({
      depositAmount: 60_000,
      depositPercentage: 0.2,
      openingLoan: 240_000,
      loanToValue: 0.8,
      retainedLiquidity: 34_000,
      fundingShortfall: 0,
    });
    expect(result.depositOptions[0]?.initialMonthlyPayment).toBeGreaterThan(
      result.selected.initialMonthlyPayment,
    );
    expect(result.depositOptions[2]?.totalInterest).toBeLessThan(
      result.selected.totalInterest,
    );
    expect(
      result.depositOptions.some(({ loanToValue }) => loanToValue === 0.6),
    ).toBe(true);
  });

  it("models fix expiry, refinancing, and rate stress", () => {
    const result = calculateMortgageOptions(assumptions());
    const firstAfterFix = result.selected.schedule.find(
      (row) => row.date === "2028-02-01",
    );

    expect(firstAfterFix?.annualRate).toBe(0.06);
    expect(firstAfterFix?.fees).toBe(999);
    expect(result.selected.balanceAtFixExpiry).toBeGreaterThan(0);
    expect(result.rateStress.map((row) => row.initialAnnualRate)).toEqual([
      0.02, 0.04, 0.06,
    ]);
    expect(result.rateStress[2]?.totalInterest).toBeGreaterThan(
      result.rateStress[1]?.totalInterest ?? 0,
    );
  });

  it("applies every dated rate and reapplies them in a stress scenario", () => {
    const result = calculateMortgageOptions(
      assumptions({
        additionalRateChanges: [
          { date: "2029-07-15", rate: 0.055 },
          { date: "2028-08-01", rate: 0.07 },
        ],
      }),
    );
    const sampleDates = [
      "2027-01-01",
      "2028-02-01",
      "2028-08-01",
      "2029-08-01",
    ];
    const rates = (schedule: typeof result.selected.schedule) =>
      sampleDates.map((date) =>
        Math.round(
          (schedule.find((row) => row.date === date)?.annualRate ?? NaN) *
            10_000,
        ),
      );
    expect(rates(result.selected.schedule)).toEqual([400, 600, 700, 550]);
    expect(rates(result.rateStress[2]?.schedule ?? [])).toEqual([
      600, 800, 900, 750,
    ]);
  });

  it("keeps the selected LTV alongside round comparison points", () => {
    const result = calculateMortgageOptions(
      assumptions({ depositAmount: 87_270 }),
    );

    expect(result.depositOptions.map(({ loanToValue }) => loanToValue)).toEqual(
      [0.75, 0.7091, 0.7, 0.6],
    );
  });

  it("covers zero interest and exact payoff", () => {
    const result = calculateMortgageOptions(
      assumptions({
        purchasePrice: 120_000,
        depositAmount: 0,
        initialAnnualRate: 0,
        followOnAnnualRate: 0,
        fixedPeriodEnd: undefined,
        refinanceFee: 0,
        purchaseFees: 0,
        taxes: 0,
        transactionCosts: 0,
        termMonths: 12,
      }),
    );

    expect(result.selected.initialMonthlyPayment).toBe(10_000);
    expect(result.selected.totalInterest).toBe(0);
    expect(result.selected.schedule).toHaveLength(12);
    expect(result.selected.schedule.at(-1)?.closingBalance).toBe(0);
  });

  it("includes overpayment penalties and pays off early", () => {
    const result = calculateMortgageOptions(
      assumptions({
        purchasePrice: 100_000,
        depositAmount: 0,
        availableFunds: 0,
        initialAnnualRate: 0,
        followOnAnnualRate: 0,
        fixedPeriodEnd: undefined,
        refinanceFee: 0,
        purchaseFees: 0,
        taxes: 0,
        transactionCosts: 0,
        termMonths: 100,
        monthlyOverpayment: 1_000,
        overpaymentAllowance: 500,
        overpaymentChargeRate: 0.1,
      }),
    );

    expect(result.selected.schedule[0]?.overpaymentCharge).toBe(50);
    expect(result.selected.schedule).toHaveLength(50);
    expect(result.selected.schedule.at(-1)?.closingBalance).toBe(0);
  });

  it("supports interest-only scenarios", () => {
    const result = calculateMortgageOptions(
      assumptions({
        repaymentType: "interest-only",
        termMonths: 12,
        fixedPeriodEnd: undefined,
        refinanceFee: 0,
      }),
    );

    expect(result.selected.schedule[0]?.principal).toBe(0);
    expect(result.selected.schedule.at(-1)?.principal).toBe(240_000);
  });
});

it("keeps the initial monthly payment separate from an earlier refinancing fee", () => {
  const result = calculateMortgageOptions(
    assumptions({ fixedPeriodEnd: "2026-01-20" }),
  );
  expect(result.selected.schedule[0]).toMatchObject({
    date: "2026-01-20",
    fees: 999,
  });
  expect(result.selected.initialMonthlyPayment).toBeGreaterThan(0);
  expect(result.selected.initialMonthlyPayment).toBe(
    result.selected.schedule[1]?.scheduledPayment,
  );
});

it("shows no instalment for an outright purchase", () => {
  const { selected } = calculateMortgageOptions(
    assumptions({
      depositAmount: 300_000,
      availableFunds: 310_000,
    }),
  );
  expect(selected.initialMonthlyPayment).toBe(0);
  expect(selected.schedule).toEqual([]);
});
