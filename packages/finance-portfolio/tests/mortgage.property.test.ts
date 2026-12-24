import fc from "fast-check";
import { expect, it } from "vitest";
import { parameters } from "../../../scripts/testing/financeProperties";
import { buildMortgageSchedule, summarizeMortgageCashFlow } from "../src/mortgage";

const loans = fc.record({
  pence: fc.integer({ min: 1, max: 60_000_000 }),
  months: fc.integer({ min: 1, max: 60 }),
  rate: fc.integer({ min: 0, max: 1500 }).map(bp => bp / 10000),
  extra: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 25000 })),
  repaymentType: fc.constantFrom("repayment", "interest-only"),
});
const pennies = (x: number) => Math.round(x * 100);

// Price equal payments independently by summing their present values.
function levelPayment(pence: number, months: number, rate: number) {
  let discountSum = 0;
  for (let m = 1; m <= months; m++) discountSum += (1 + rate / 12) ** -m;
  return pence / discountSum;
}

// The 100-case run can exceed five seconds alongside the other finance suites.
// Leave the larger fuzz run on its own configured timeout.
const mortgageOptions = parameters.numRuns <= 100 ? { timeout: 15_000 } : {};
it("settles the mortgage by maturity and reconciles each payment to the penny", mortgageOptions, () => {
  fc.assert(fc.property(loans, ({ pence, months, rate, extra, repaymentType }) => {
    const firstPaymentDate = "2027-01-31";
    const schedule = buildMortgageSchedule({
      openingBalance: -pence / 100, initialAnnualRate: rate, repaymentType,
      monthlyOverpayment: extra / 100,
      terms: { firstPaymentDate, remainingTermMonths: months,
        overpayments: [], termChanges: [], fees: [{ date: firstPaymentDate, amount: 5 }] },
    });
    expect(schedule.length).toBeLessThanOrEqual(months);
    const monthly = levelPayment(pence, months, rate);
    let balance = pence;
    for (const [i, row] of schedule.entries()) {
      expect(pennies(row.openingBalance)).toBe(balance);
      expect(Math.abs(pennies(row.interest) - balance * rate / 12)).toBeLessThanOrEqual(0.500001);
      if (repaymentType === "interest-only" && i + 1 < months)
        expect(pennies(row.principal)).toBe(Math.min(balance, extra));
      if (repaymentType === "repayment" && i + 1 < months) {
        const due = Math.min(monthly, balance + pennies(row.interest));
        expect(Math.abs(pennies(row.scheduledPayment) - due)).toBeLessThanOrEqual(0.50001);
      }
      expect(pennies(row.overpayment)).toBe(Math.min(extra,
        balance + pennies(row.interest) - pennies(row.scheduledPayment)));
      balance -= pennies(row.principal);
      expect(pennies(row.closingBalance)).toBe(balance);
      expect(pennies(row.totalDue)).toBe(pennies(row.interest) + pennies(row.principal) + (i ? 0 : 500));
    }
    expect(balance).toBe(0);
    const summary = summarizeMortgageCashFlow(schedule, firstPaymentDate);
    if (!summary) throw new Error("Missing mortgage summary");
    expect(pennies(summary.annualRequiredCashFlow)).toBe(
      pennies(summary.annualPrincipal) + pennies(summary.annualEconomicCost));
  }), { ...parameters, examples: [[{ pence: 1, months: 2, rate: 0, extra: 0, repaymentType: "repayment" }]] });
});

it("settles half-penny mortgage interest once at the payment boundary", () => {
  // £201 × 6% / 12 = £1.005. The capital is due at maturity.
  const schedule = buildMortgageSchedule({
    openingBalance: -201, initialAnnualRate: 0.06, repaymentType: "interest-only",
    terms: { firstPaymentDate: "2027-01-31", remainingTermMonths: 2,
      overpayments: [], termChanges: [], fees: [] },
  });
  expect(schedule.map(({ interest, totalDue }) => [interest, totalDue])).toEqual([
    [1.01, 1.01], [1.01, 202.01],
  ]);
});

it("posts interim fees and principal on their dates, accruing interest on the remaining balance", () => {
  const schedule = buildMortgageSchedule({
    openingBalance: -1200, initialAnnualRate: 0.12, repaymentType: "interest-only",
    terms: {
      firstPaymentDate: "2027-01-01", remainingTermMonths: 13, termChanges: [],
      fees: [{ date: "2027-01-15", amount: 5 }, { date: "2027-01-10", amount: 3 }],
      overpayments: [
        { date: "2027-01-15", amount: 100 },
        { date: "2027-01-15", amount: 210 },
        { date: "2027-02-01", amount: 10 },
      ],
      overpaymentAllowance: { amount: 300, chargeRate: 0.1 },
    },
  });
  expect(schedule.slice(0, 4).map(r => [r.date, r.principal, r.interest, r.totalDue])).toEqual([
    ["2027-01-01", 0, 12, 12],
    ["2027-01-10", 0, 0, 3],
    ["2027-01-15", 310, 0, 316],
    // 14 days at £1200 and 17 days at £890. Both overpayments use the same allowance.
    ["2027-02-01", 10, 10.3, 21.3],
  ]);
  expect(schedule.at(-1)).toMatchObject({ date: "2028-01-01", closingBalance: 0 });
  expect(summarizeMortgageCashFlow(schedule, "2027-01-01")).toEqual({
    annualRequiredCashFlow: 440.3, annualEconomicCost: 120.3, annualPrincipal: 320, payoffDate: "2028-01-01",
  });
});

it("settles accrued interest on an early payoff and stops charging on that date", () => {
  const schedule = buildMortgageSchedule({
    openingBalance: -1000, initialAnnualRate: 0.365, accrualStartDate: "2027-01-01",
    rateChanges: [{ date: "2027-01-06", rate: 0.073 }],
    terms: {
      firstPaymentDate: "2027-02-01", remainingTermMonths: 12, termChanges: [],
      fees: [{ date: "2027-01-03", amount: 2 }, { date: "2027-01-14", amount: 25 }],
      overpayments: [{ date: "2027-01-11", amount: 1200 }],
    },
  });
  expect(schedule).toHaveLength(2);
  expect(schedule.at(-1)).toMatchObject({
    date: "2027-01-11", interest: 6, principal: 1000, closingBalance: 0, totalDue: 1006,
  });
});

it("reduces a negative-rate repayment without changing the final principal", () => {
  const schedule = buildMortgageSchedule({
    openingBalance: -1200, initialAnnualRate: -0.012,
    terms: { firstPaymentDate: "2027-01-01", remainingTermMonths: 1,
      fees: [], termChanges: [], overpayments: [] },
  });
  expect(schedule[0]).toMatchObject({ principal: 1200, totalDue: 1198.8, interest: -1.2 });
});

it("keeps the monthly payment and term when a fee falls before the first instalment", () => {
  const schedule = buildMortgageSchedule({
    openingBalance: 200, initialAnnualRate: 0,
    terms: { firstPaymentDate: "2027-04-01", remainingTermMonths: 2,
      fees: [{ date: "2027-02-02", amount: 20 }], termChanges: [], overpayments: [] },
  });
  expect(schedule.map(row => row.totalDue)).toEqual([20, 100, 100]);
});

it("caps a mid-month payoff at the debt after interest credits", () => {
  const schedule = buildMortgageSchedule({
    openingBalance: -1200, initialAnnualRate: -0.012,
    terms: { firstPaymentDate: "2027-02-01", remainingTermMonths: 12,
      fees: [], termChanges: [], overpayments: [{ date: "2027-01-16", amount: 1199.99 }] },
  });
  expect(schedule).toHaveLength(1);
  expect(schedule[0]).toMatchObject({
    date: "2027-01-16", principal: 1200, interest: -0.58, totalDue: 1199.42, closingBalance: 0,
  });
});
