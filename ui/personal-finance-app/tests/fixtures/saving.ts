import type { PathInput } from "../../domain/savingPaths";
import { savingPlan } from "../../domain/savingPlan";
import { stopInput } from "./retirementStop";

export function savingsForecast() {
  const input = stopInput();
  const { facts } = input;
  facts.startDate = "2026-12-05";
  facts.plannedRetirementDate = "2027-06-01";
  facts.annualNetEmploymentIncome = 36000;
  input.endDate = "2027-12-05";
  const account = {
    provider: "Bank",
    liquidity: "liquid",
    expectedAnnualReturn: 0,
    balance: 0,
  } as const;
  facts.accounts = [
    {
      ...account,
      id: "cash",
      name: "Current",
      assetType: "cash",
      taxWrapper: "taxable",
      balance: 10000,
      accessPolicy: {
        canFundOrdinarySpending: true,
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
        taxTreatment: { kind: "fixed-rate", rate: 0 },
      },
    },
    {
      ...account,
      id: "isa",
      name: "Shares",
      assetType: "stocks",
      taxWrapper: "isa",
    },
    {
      ...account,
      id: "fund",
      name: "Fund",
      assetType: "stocks",
      taxWrapper: "taxable",
    },
    {
      ...account,
      id: "p",
      name: "Work",
      assetType: "stocks",
      taxWrapper: "pension",
    },
    {
      ...account,
      id: "home",
      name: "Loan",
      assetType: "mortgage",
      balance: -2000,
      liquidity: "illiquid",
    },
  ];
  facts.withdrawalOrder = ["cash", "isa", "fund", "p"];
  facts.contributionPlans = [
    { accountId: "p", annualEmployeeGross: 3000, annualEmployer: 2000 },
  ];
  facts.mortgagePayments = [
    {
      date: "2027-01-02",
      accountId: "home",
      principal: 1000,
      interest: 20,
      fees: 0,
    },
    {
      date: "2027-02-02",
      accountId: "home",
      principal: 1000,
      interest: 10,
      fees: 0,
    },
  ];
  return input;
}

export function savingsInput(): PathInput {
  const plan = savingPlan(savingsForecast());
  return {
    plan,
    accounts: plan.accounts.filter((a) => a.id !== "cash"),
    cappedLoans: new Set(),
    history: [],
    offer: {
      date: plan.startDate,
      gross: 60000,
      employee: 3000,
      employer: 2000,
      employerMatch: 0,
      isaUsed: 0,
      jurisdiction: "england-and-northern-ireland",
    },
    scenario: {
      id: "trial",
      name: "Save",
      memberId: "p1",
      annualExtra: 1200,
      startDate: "2027-01-01",
      retirementDate: plan.retirementDate,
      allowanceDate: plan.startDate,
      isaUsed: 0,
      shockPercent: 20,
      tiers: [],
    },
  };
}

export const loan = {
  expectedAnnualReturn: 0,
  mortgageTerms: {
    firstPaymentDate: "2027-01-02",
    remainingTermMonths: 2,
    fees: [],
    termChanges: [],
    overpayments: [],
  },
};
