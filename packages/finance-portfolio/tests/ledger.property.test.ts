import fc from "fast-check";
import { expect, it } from "vitest";
import { parameters } from "../../../scripts/testing/financeProperties";
import { growBalance, memberAmount, projectFund, reconcilePayPeriod } from "../src/ledger";

const amount = fc.integer({ min: 0, max: 1_000_000 });
const weights = fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 2, maxLength: 8 });

it("allocates every penny to one owner and preserves the split when the sign changes", () => {
  fc.assert(fc.property(amount, weights, (pence, parts) => {
    const personal = { kind: "personal" as const, memberId: "owner" };
    expect(memberAmount(personal, "owner")(-pence / 100)).toBe(-(pence / 100) || 0);
    expect(memberAmount(personal, "other")(pence / 100)).toBe(0);
    const total = parts.reduce((sum, n) => sum + n, 0);
    const shares = parts.map((n, i) => ({ memberId: String(i), share: n / total }));
    const owner = { kind: "shared" as const, shares };
    let allocated = 0;
    for (const { memberId, share } of shares) {
      const portion = memberAmount(owner, memberId);
      const actual = Math.round(portion(pence / 100) * 100);
      expect(Math.abs(actual - share * pence)).toBeLessThanOrEqual(1);
      expect(portion(-pence / 100) + portion(pence / 100)).toBe(0);
      allocated += actual;
    }
    expect(allocated).toBe(pence);
    expect(memberAmount(owner, "other")(pence / 100)).toBe(0);
  }), { ...parameters, examples: [[1, [1, 1]]] });
});

it("balances the fund after costs, withdrawals and any unmet spending", () => {
  fc.assert(fc.property(fc.record({
    opening: amount, deposits: amount, requested: amount,
    timing: fc.constantFrom("beginning", "end"),
    rate: fc.integer({ min: -99, max: 100 }).map(n => n / 100),
    feeRate: fc.integer({ min: 0, max: 10 }).map(n => n / 100),
    taxRate: fc.integer({ min: 0, max: 60 }).map(n => n / 100),
  }), input => {
    const { opening, deposits, requested, timing, rate, feeRate, taxRate } = input;
    const fund = projectFund(input);
    const before = timing === "beginning";
    const invested = before ? Math.max(0, opening + deposits - requested) : opening;
    const value = invested * (1 + rate);
    const fees = value * feeRate;
    const profit = value - fees - invested;
    const afterTax = value - fees - Math.max(0, profit * taxRate);
    const available = before ? opening + deposits : afterTax + deposits;
    expect(fund.fees).toBeCloseTo(fees, 6);
    expect(fund.taxes).toBeCloseTo(Math.max(0, profit * taxRate), 6);
    expect(fund.withdrawals).toBeCloseTo(Math.min(requested, available), 6);
    expect(fund.shortfall).toBeCloseTo(Math.max(0, requested - available), 6);
    expect(fund.closing).toBeCloseTo(before ? afterTax : Math.max(0, available - requested), 6);
    expect(growBalance(invested, rate, -fees - fund.taxes)).toBeCloseTo(afterTax, 6);
  }), parameters);
});

it("separates external funding and principal from spending and market changes", () => {
  fc.assert(fc.property(amount, amount, amount, amount, amount, (pay, bills, principal, gift, loss) => {
    const period = { openingNetWorth: 100, closingNetWorth: 100 + pay - bills + gift - loss + principal,
      income: pay, cumulativePrincipal: principal };
    const recorded = reconcilePayPeriod(period, [
      { kind: "personalSaving", amount: pay - bills }, { kind: "external", amount: gift },
    ], "recorded-flows");
    expect(recorded.currentExpenditure).toBe(bills);
    expect(recorded.valuationGain).toBe(-loss || 0);
    expect(recorded.externalCapitalFlow).toBe(gift);
    const estimated = reconcilePayPeriod(period, [], "balance-change");
    expect(estimated.expenditure).toBe(bills - gift + loss);
    expect(estimated.valuationGain).toBe(0);
  }), parameters);
});

it("assigns the last penny when three equal ownership shares round down at eight decimals", () => {
  const shares = ["a", "b", "c"].map(memberId => ({ memberId, share: 0.33333333 }));
  const amounts = shares.map(({ memberId }) => memberAmount({ kind: "shared", shares }, memberId)(1_000_000));
  expect(amounts).toEqual([333_333.33, 333_333.33, 333_333.34]);
});
