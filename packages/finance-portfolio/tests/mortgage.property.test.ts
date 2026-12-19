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

it("settles the mortgage by maturity and reconciles each payment to the penny", () => {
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
