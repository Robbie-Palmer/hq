import type { RetirementStopSearchInput } from "../../domain/retirementProjectionRange";

export function stopInput(): RetirementStopSearchInput {
  return {
    assumption: {
      id: "central",
      name: "Central",
      annualReturn: 0,
      annualInflation: 0,
      annualSpendingChange: 0,
      annualFeeRate: 0,
      longevityYears: 30,
      earlyReturnShock: 0,
      earlyReturnShockYears: 0,
    },
    endDate: "2027-04-30",
    facts: {
      openingSnapshot: true,
      startDate: "2027-01-31",
      plannedRetirementDate: "2027-01-31",
      annualSpending: 1200,
      annualNetEmploymentIncome: 2400,
      delayedIncomeAnnual: 0,
      delayedIncomeStartDate: "2027-05-01",
      accounts: [
        {
          id: "cash",
          name: "Savings",
          provider: "Bank",
          assetType: "cash",
          taxWrapper: "isa",
          liquidity: "liquid",
          expectedAnnualReturn: 0,
          balance: 100,
        },
      ],
      withdrawalOrder: ["cash"],
    },
  };
}
