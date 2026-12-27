import fc from "fast-check";
import type { HouseholdPlan, PlanAccount } from "../src";

export const date = (index: number) => new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 10);
export const startDate = date(0);
export const money = fc.integer({ min: 0, max: 500_000 }).map(pence => pence / 100);
export const timing = fc.integer({ min: 1, max: 7 });
export const rate = fc.integer({ min: -30, max: 30 }).map(percent => percent / 100);
export const household = fc.record({
  cash: money, pot: money, salary: money, pension: money, budget: money,
  unlock: timing, stop: timing, growth: rate,
  tax: fc.integer({ min: 0, max: 60 }).map(percent => percent / 100),
});
export type Generated<A> = A extends fc.Arbitrary<infer T> ? T : never;
export type Example = Generated<typeof household>;

export function account(id: string, kind: PlanAccount["kind"], balance: number): PlanAccount {
  return { id, name: id, kind, balance, annualRealReturn: 0, taxRate: 0, feeRate: 0, accessibleFrom: startDate };
}

export function planFor(e: Example): HouseholdPlan {
  return {
    startDate, endDate: date(6), retirementDate: date(e.stop),
    accounts: [
      account("bank", "cash", e.cash),
      { ...account("pot", "pension", e.pot), taxRate: e.tax, feeRate: 0.01,
        annualRealReturn: e.growth, accessibleFrom: date(e.unlock) },
    ],
    withdrawalOrder: ["bank", "pot"], annualSpending: e.budget * 12,
    annualInflation: 0, withdrawalRate: 0.04,
    work: [{ startDate, annualNetPay: e.salary * 12, annualPension: e.pension * 12 }],
    flows: [],
  };
}
