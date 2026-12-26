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

  it("keeps dated salary in the rental tax bands and pays it on statement day", () => {
    const dated: HouseholdPlan = {
      ...plan,
      periods: [
        "2027-01-01",
        "2027-02-01",
        "2027-03-01",
        "2027-04-01",
        "2027-05-01",
        "2027-06-01",
        "2027-07-01",
      ].map((date) => ({ date, flows: [] })),
    };
    const taxedRental: RentalProperty = {
      ...rental,
      existing: true,
      start: plan.startDate,
      saleDate: undefined,
      loan: 0,
      owners: [{ memberId: "a", share: 100, income: 50_000, laterIncome: 0 }],
    };
    const trial: HouseholdScenario = {
      id: "taxed-let",
      name: "Taxed let",
      currency: "GBP",
      annualSpending: 0.01,
      endDate: plan.endDate,
      members: [
        {
          memberId: "a",
          stopDate: plan.endDate,
          monthlyTakeHome: 3000,
          monthlyPension: 0,
          monthlyLaterIncome: 0,
        },
      ],
      rental: taxedRental,
    };

    const projection = rentalAlternatives(
      householdWorkPlan(dated, trial),
      taxedRental,
    )[0];

    expect(projection?.rows[1]?.earnings).toBe(3000);
    expect(
      projection?.rows.reduce(
        (total, row) => total + (row.rental?.incomeTax ?? 0),
        0,
      ),
    ).toBeGreaterThan(0);
  });

  it("includes dated plan flows in retirement ranking", async () => {
    const cost: HouseholdPlan = {
      ...plan,
      accounts: [{ ...account, balance: 0 }],
      periods: [
        "2027-01-01",
        "2027-02-01",
        "2027-03-01",
        "2027-04-01",
        "2027-05-01",
        "2027-06-01",
        "2027-07-01",
      ].map((date) => ({ date, flows: [] })),
      flows: [{ date: "2027-03-01", label: "Planned cost", amount: -1000 }],
    };

    const result = await rankTimelines(
      {
        candidates: [{ key: "cost", label: "Cost", plan: cost }],
        today: startDate,
      },
      new AbortController().signal,
      () => {},
    );

    expect(result.rows[0]?.now).toBeNull();
  });

  it("places the default sale on the last available statement", () => {
    const monthEnd: HouseholdPlan = {
      ...plan,
      startDate: "2027-01-31",
      endDate: "2027-07-15",
      retirementDate: "2027-07-15",
      periods: [
        "2027-01-31",
        "2027-02-28",
        "2027-03-31",
        "2027-04-30",
        "2027-05-31",
        "2027-06-30",
      ].map((date) => ({ date, flows: [] })),
    };
    const existing = {
      ...rental,
      existing: true,
      start: monthEnd.startDate,
      saleDate: undefined,
    };
    const paths = rentalAlternatives(withRental(monthEnd, existing), existing);
    const sale = paths.find((path) => path.key === "sale");

    expect(sale?.label).toBe("Sell Jun 2027");
    expect(sale?.plan.rental?.rows.at(-1)?.sale).toBe(true);
    expect(sale?.rows.at(-1)?.balances["rental:property"]).toBe(0);
  });
});
