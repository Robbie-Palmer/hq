// @vitest-environment node

import {
  type HouseholdPlan,
  type PlanAccount,
  withRental,
} from "finance-portfolio";
import type {
  HouseholdScenario,
  RentalProperty,
} from "personal-finance-contracts/planner-drafts";
import { describe, expect, it } from "vitest";
import { householdWorkPlan } from "../../domain/householdScenario";
import { rentalAlternatives } from "../../domain/rentalAlternatives";
import { rankTimelines } from "../../domain/scenarioComparison";

const startDate = "2027-01-01";
const account: PlanAccount = {
  id: "bank",
  name: "Cash",
  balance: 50_000,
  kind: "cash",
  annualRealReturn: 0,
  accessibleFrom: startDate,
  taxRate: 0,
  feeRate: 0,
};
const plan: HouseholdPlan = {
  startDate,
  endDate: "2027-07-01",
  retirementDate: "2027-07-01",
  accounts: [account],
  withdrawalOrder: [account.id],
  annualSpending: 0,
  annualInflation: 0,
  withdrawalRate: 0.04,
  flows: [],
  work: [],
};
const rental: RentalProperty = {
  existing: false,
  start: "2027-02-01",
  value: 100_000,
  costBasis: 0,
  region: "england-ni",
  additional: false,
  purchaseFees: 500,
  saleFees: 800,
  rent: 1000,
  management: 10,
  vacancy: 0,
  insurance: 120,
  repairs: 1080,
  growth: 0,
  loan: 60_000,
  interestOnly: true,
  years: 10,
  rate: 4,
  resetRate: 6,
  resetFee: 0,
  saleDate: "2027-05-01",
  benchmarkRate: 0,
  owners: [{ memberId: "a", share: 100, income: 0, laterIncome: 0 }],
};

describe("rental alternatives", () => {
  it("applies a saved let to the household plan", () => {
    const scenario: HouseholdScenario = {
      id: "timeline",
      name: "Rental trial",
      currency: "GBP",
      annualSpending: 0.01,
      endDate: plan.endDate,
      members: [
        {
          memberId: "a",
          stopDate: plan.endDate,
          monthlyTakeHome: 0,
          monthlyPension: 0,
          monthlyLaterIncome: 0,
        },
      ],
      rental,
    };

    const result = householdWorkPlan(plan, scenario);

    expect(result.rental?.rows).toHaveLength(4);
    expect(result.accounts.map(({ id }) => id)).toEqual([
      "bank",
      "rental:property",
      "rental:mortgage",
    ]);
  });

  it("compares hold, sale, investment and stress from the same opening assets", async () => {
    const home: PlanAccount = {
      ...account,
      id: "home",
      name: "Home",
      kind: "property",
      balance: 250_000,
      accessibleFrom: null,
    };
    const active = withRental(
      { ...plan, accounts: [...plan.accounts, home] },
      rental,
    );

    const paths = rentalAlternatives(active, rental);

    expect(paths.map(({ key }) => key)).toEqual([
      "hold",
      "sale",
      "invest",
      "stress",
    ]);
    for (const path of paths) {
      expect(path.rows[0]?.netWorth).toBe(300_000);
      expect(path.rows.at(-1)?.balances.home).toBe(250_000);
    }
    const result = await rankTimelines(
      {
        candidates: paths.map(({ key, label, plan: candidate }) => ({
          key,
          label,
          plan: candidate,
        })),
        today: startDate,
      },
      new AbortController().signal,
      () => {},
    );
    expect(result.excluded).toEqual([]);
    expect(result.rows.map(({ key }) => key)).toEqual([
      "hold",
      "sale",
      "invest",
      "stress",
    ]);
  });
});
