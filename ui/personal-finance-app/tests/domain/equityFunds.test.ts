import type { HouseholdPlan } from "finance-portfolio";
import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import { expect, it } from "vitest";
import {
  compareFunds,
  eligibleFunds,
  type FundTrial,
  linkFundTaxes,
  sellAfter,
} from "../../domain/equityFunds";

const trial: FundTrial = {
  date: "2026-12-27",
  jurisdiction: "england-and-northern-ireland",
  fund: "uk-accumulation",
  amount: 10_000,
  pooledCost: 7_000,
  isa: 5_000,
  pay: 50_000,
  totalReturn: 0.05,
  incomeYield: 0.02,
  dividends: 0,
  interest: 0,
  gains: 0,
  workingYears: 2,
  retirementYears: 2,
  retirementIncome: 5_000,
  draw: 3_000,
  firstRoom: 2_000,
  laterRoom: 1_000,
  exemptOnly: true,
};

it("compares withdrawal order and both Bed and ISA policies", () => {
  const paths = compareFunds(trial);
  expect(paths).toHaveLength(4);
  expect(
    paths.map(({ withdrawal, migration }) => [withdrawal, migration]),
  ).toEqual([
    ["taxable-first", "none"],
    ["isa-first", "none"],
    ["taxable-first", "exempt"],
    ["isa-first", "exempt"],
  ]);
  expect(paths.every((path) => path.years.length === 4)).toBe(true);
  expect(compareFunds({ ...trial, exemptOnly: false })[2]?.migration).toBe(
    "room",
  );
  expect(() => compareFunds({ ...trial, amount: 0, isa: 0 })).toThrow(
    /value of the fund or ISA/,
  );
  expect(sellAfter(trial, 10_000, 0)).toBeNull();
  expect(sellAfter(trial, 10_000, 2)?.proceeds).toBeGreaterThan(10_000);
});

function fund(id: string, isin: string, amount: number): FundScenario {
  return {
    id,
    accountId: "global",
    name: id,
    memberId: "primary",
    date: "2026-09-20",
    isin,
    jurisdiction: "england-and-northern-ireland",
    fund: "uk-accumulation",
    rules: "reviewed",
    amount,
    pooledCost: id === "first" ? 1_000 : 4_000,
    isa: 0,
    pay: 47_000,
    totalReturn: 0.05,
    incomeYield: id === "first" ? 0.01 : 0.02,
    dividends: 100,
    interest: 200,
    gains: 0,
    workingYears: 10,
    retirementYears: 30,
    retirementIncome: 6_000,
    draw: 5_000,
    firstRoom: 1_000,
    laterRoom: 2_000,
    exemptOnly: true,
  };
}

it("links a mixed taxable account to its pooled costs and weighted income", () => {
  const plan: HouseholdPlan = {
    startDate: "2026-12-01",
    endDate: "2027-12-01",
    retirementDate: "2027-01-01",
    accounts: [
      {
        id: "global",
        name: "Global",
        kind: "taxable",
        balance: 10_000,
        annualRealReturn: 0,
        feeRate: 0,
        taxRate: 0.2,
        accessibleFrom: "2026-12-01",
      },
    ],
    withdrawalOrder: ["global"],
    work: [],
    flows: [],
    annualSpending: 1_200,
    annualInflation: 0,
    withdrawalRate: 0.04,
  };
  const tracker = {
    fundScenarios: [
      fund("first", "GB00BD3RZ582", 6_000),
      fund("second", "GB00B3X7QG63", 4_000),
    ],
    accountDetails: [
      {
        id: "global",
        isOpen: true,
        currency: "GBP" as const,
        assetType: "stocks" as const,
        taxWrapper: "taxable" as const,
      },
    ],
    householdAccounts: [
      {
        id: "global",
        ownership: { kind: "personal" as const, memberId: "primary" },
      },
    ],
  };
  const linked = linkFundTaxes(tracker, plan);
  expect(linked.accounts[0]).toMatchObject({
    ownerId: "primary",
    taxRate: 0,
    fundTax: {
      pooledCostPence: 500_000,
      incomeYield: 0.014,
      positions: [
        { amountPence: 600_000, pooledCostPence: 100_000 },
        { amountPence: 400_000, pooledCostPence: 400_000 },
      ],
    },
  });
  expect(linkFundTaxes({ ...tracker, householdAccounts: [] }, plan)).toEqual(
    plan,
  );
  expect(eligibleFunds(tracker, plan, "primary")).toEqual(plan.accounts);
  expect(eligibleFunds(tracker, plan, "another-member")).toEqual([]);
});
