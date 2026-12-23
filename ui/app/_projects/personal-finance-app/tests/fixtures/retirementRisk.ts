import type { HouseholdPlan } from "finance-portfolio";

export const plan: HouseholdPlan = {
  startDate: "2026-12-01",
  endDate: "2029-12-01",
  retirementDate: "2028-01-01",
  accounts: [
    {
      id: "isa",
      name: "ISA",
      kind: "isa",
      assetClass: "stocks",
      balance: 10000,
      annualRealReturn: 0,
      accessibleFrom: "2026-12-01",
      taxRate: 0,
      feeRate: 0,
    },
  ],
  withdrawalOrder: ["isa"],
  work: [],
  flows: [],
  annualSpending: 1200,
  annualInflation: 0,
  withdrawalRate: 0.04,
};
