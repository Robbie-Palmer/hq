import { expect, it } from "vitest";
import {
  type HouseholdPlan,
  incidentDistribution,
  type Let,
  pensionComparison,
  projectHousehold,
  type RecordedProperty,
  recoveryMonths,
  rentalCalculator,
  rentalEntry,
  ukDeathProbability,
  withRental,
} from "../src";
import { account, date, startDate } from "./generatedHousehold";

const plan: HouseholdPlan = {
  startDate,
  endDate: date(6),
  retirementDate: date(1),
  accounts: [account("bank", "cash", 50000)],
  withdrawalOrder: ["bank"],
  annualSpending: 0,
  annualInflation: 0,
  withdrawalRate: 0.04,
  flows: [],
  work: [],
};
const rental: Let = {
  existing: false,
  start: date(1),
  value: 100000,
  costBasis: 90000,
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
  loan: 60000,
  interestOnly: true,
  years: 10,
  rate: 4,
  resetRate: 6,
  resetDate: date(3),
  resetFee: 100,
  saleDate: date(5),
  benchmarkRate: 0,
  owners: [{ memberId: "a", share: 100, income: 0, laterIncome: 0 }],
};

it("reconciles purchase, rent, refinancing and sale against investing the deposit", () => {
  expect(rentalEntry(rental)).toMatchObject({ cash: 40500, basis: 100500, netYield: 9.6 });
  const rows = projectHousehold(withRental(plan, rental));
  expect(rows[1]).toMatchObject({ accessible: 9500, property: 100000, liabilities: -60000 });
  // £800 after costs, then interest of £200, £200, £300 and £300 plus one £100 fee.
  expect(rows.slice(2, 6).map((r) => r.rental?.netRent)).toEqual([600, 500, 500, 500]);
  expect(rows[5]?.rental?.proceeds).toBe(39200);
  expect(rows.at(-1)).toMatchObject({ netWorth: 50800, liabilities: 0, property: 0 });
  const alternative = projectHousehold(withRental(plan, rental, "invest"));
  expect(alternative.at(-1)?.netWorth).toBe(50000);
  const stress = projectHousehold(withRental(plan, rental, "stress"));
  expect(stress[2]?.rental).toMatchObject({ rent: 0, repairs: 5090 });
  expect(stress[4]?.rental?.interest).toBe(400);
});

it("posts a rental purchase and sale on dated statement boundaries", () => {
  const statements = {
    ...plan,
    endDate: date(5),
    periods: [1, 2, 3, 4, 5].map((index) => ({
      date: date(index).replace("-01", index === 2 ? "-28" : "-27"),
      flows: [],
    })),
  };

  const rows = projectHousehold(withRental(statements, rental));

  expect(rows.find((row) => row.rental?.purchase)?.rental).toMatchObject({
    purchase: true,
    date: "2027-02-27",
  });
  expect(rows.at(-1)?.rental).toMatchObject({
    sale: true,
    date: "2027-06-27",
    proceeds: 39_200,
  });
});

it("sells an underwater rental using savings and records any remaining gap", () => {
  const r = { ...rental, existing: true, loan: 160000, saleDate: date(1), rent: 0, rate: 0 };
  const sale = projectHousehold(withRental(plan, r, "invest"))[1]!;
  // Mortgage exceeds value, but the gain on cost still incurs £1,116 tax.
  expect(sale.saleFunding?.[0]).toMatchObject({
    negativeEquity: 60000,
    cashRequired: 61916,
    gap: 11916,
  });
  expect(sale).toMatchObject({ property: 0, liabilities: -11916, accessible: 0, shortfall: 11916 });
  expect(sale.rental?.investment).toBe(0);
});

it("switches from home to letting without duplicating the property or applying two exemptions", () => {
  const home = {
    date: date(-60),
    use: "home" as const,
    rent: 0,
    management: 0,
    vacancy: 0,
    repairs: 0,
    insurance: 0,
  };
  const property: RecordedProperty = {
    id: "house",
    mortgageIds: [],
    basis: 80000,
    share: 1,
    sale: { date: date(5), fees: 1000 },
    owners: [{ memberId: "a", share: 100, income: 30000, laterIncome: 30000 }],
    history: [home, { ...home, date: date(2), use: "rental", rent: 1000 }],
  };
  const rented = {
    ...plan,
    accounts: [...plan.accounts, account("house", "property", 100000)],
    properties: [property],
  };
  const calendar = rentalCalculator(rented);
  const months = calendar(rented);
  expect(calendar(rented)).toBe(months);
  expect(months.get(date(1))?.[0]?.netRent).toBe(0);
  expect(months.get(date(2))?.[0]?.netRent).toBe(800);
  // One month at 20%, then three at the modelled April 2027 rate of 22%.
  expect(months.get(date(5))?.[0]).toMatchObject({ netRent: 780, proceeds: 99000, relief: 1 });
  expect(projectHousehold(rented).at(-1)?.netWorth).toBe(152140);
  expect(() =>
    rentalCalculator({ ...rented, properties: [property, { ...property, id: "other" }] }),
  ).toThrow(/overlapping/);
  expect(() => rentalCalculator({ ...plan, properties: [property] })).toThrow(/valuation/);
});

it("does not tax later income before its dated start", () => {
  const property: RecordedProperty = {
    id: "house",
    mortgageIds: [],
    basis: 100000,
    share: 1,
    owners: [
      {
        memberId: "a",
        share: 100,
        income: 0,
        laterIncome: 60000,
        laterIncomeDate: "2030-04-01",
      },
    ],
    history: [
      {
        date: "2020-01-01",
        use: "rental",
        rent: 1000,
        management: 0,
        vacancy: 0,
        repairs: 0,
        insurance: 0,
      },
    ],
  };
  const delayed: HouseholdPlan = {
    ...plan,
    startDate: "2028-03-01",
    endDate: "2028-08-01",
    retirementDate: "2028-04-01",
    accounts: [
      account("bank", "cash", 0),
      account("house", "property", 100000),
    ],
    properties: [property],
    work: [
      {
        memberId: "a",
        startDate: "2028-03-01",
        endDate: "2028-04-01",
        annualNetPay: 0,
        annualPension: 0,
      },
    ],
  };
  const tax = (input: HouseholdPlan) =>
    [...rentalCalculator(input)(input).values()]
      .flat()
      .reduce((sum, row) => sum + row.incomeTax, 0);
  expect(tax(delayed)).toBe(0);
  expect(
    tax({
      ...delayed,
      properties: [
        {
          ...property,
          owners: property.owners.map(
            ({ laterIncomeDate: _date, ...owner }) => owner,
          ),
        },
      ],
    }),
  ).toBeGreaterThan(0);
});

it("taxes dated extra income while its owner is still working", () => {
  const property: RecordedProperty = {
    id: "house",
    mortgageIds: [],
    basis: 100000,
    share: 1,
    owners: [
      {
        memberId: "a",
        share: 100,
        income: 12000,
        laterIncome: 60000,
        laterIncomeDate: "2028-04-01",
      },
    ],
    history: [
      {
        date: "2020-01-01",
        use: "rental",
        rent: 1000,
        management: 0,
        vacancy: 0,
        repairs: 0,
        insurance: 0,
      },
    ],
  };
  const working: HouseholdPlan = {
    ...plan,
    startDate: "2028-03-01",
    endDate: "2028-08-01",
    retirementDate: "2028-07-01",
    accounts: [
      account("bank", "cash", 0),
      account("house", "property", 100000),
    ],
    properties: [property],
    work: [
      {
        memberId: "a",
        startDate: "2028-03-01",
        endDate: "2028-07-01",
        annualNetPay: 0,
        annualPension: 0,
      },
    ],
  };
  const tax = (input: HouseholdPlan) =>
    [...rentalCalculator(input)(input).values()]
      .flat()
      .reduce((sum, row) => sum + row.incomeTax, 0);
  const afterWork = {
    ...working,
    properties: [
      {
        ...property,
        owners: property.owners.map((owner) => ({
          ...owner,
          laterIncomeDate: "2028-07-01",
        })),
      },
    ],
  };
  expect(tax(working)).toBeGreaterThan(tax(afterWork));
});

it("can bridge one month out of cash before the pension covers spending", () => {
  const working = {
    ...plan,
    annualSpending: 1200,
    accounts: [account("bank", "cash", 100)],
    statePension: { startDate: date(4), annualNet: 1200, source: "forecast" },
    work: [{ startDate, annualNetPay: 1200, annualPension: 0 }],
  };
  expect(pensionComparison(working, date(1))).toMatchObject({
    withPension: date(3),
    without: date(6),
    months: 1,
    withdrawals: 100,
    receipts: 300,
    previousGap: { stop: date(2), date: date(3), shortfall: 100 },
  });
  expect(pensionComparison({ ...working, work: [] }, date(1))).toMatchObject({
    gap: { date: date(2), shortfall: 100 },
  });
});

it("preserves annual incident probability across monthly trials and caps time to recovery", () => {
  const risk = ukDeathProbability("Female", 40);
  expect(incidentDistribution(Array(12).fill(risk)).at(-1)).toBeCloseTo(risk, 12);
  expect(() => ukDeathProbability("Male", 101)).toThrow(/ages/);
  expect(() => incidentDistribution([-0.01])).toThrow(/probability/);
  expect([0, 0.5, 1].map((chance) => recoveryMonths(0.8, chance, 12))).toEqual([12, 3, 1]);
});

it("uses the statement containing the mortgage and keeps salary unavailable until payday", () => {
  const property: RecordedProperty = {
    id: "house",
    mortgageIds: ["loan"],
    basis: 100000,
    share: 1,
    owners: rental.owners,
    history: [{ ...rental, date: startDate, use: "rental", rent: 0, repairs: 0, insurance: 0 }],
  };
  const rows = projectHousehold({
    ...plan,
    startDate: "2027-01-15",
    endDate: "2027-03-15",
    retirementDate: "2027-03-15",
    accounts: [
      account("bank", "cash", 0),
      account("house", "property", 100000),
      { ...account("loan", "debt", -20000), isMortgage: true },
    ],
    work: [{ memberId: "a", startDate, annualNetPay: 12000, annualPension: 0 }],
    properties: [property],
    periods: [
      {
        date: "2027-02-15",
        flows: [{ date: "2027-01-30", label: "Loan", debtId: "loan", amount: -400, principal: 300 }],
      },
      { date: "2027-03-15", flows: [] },
    ],
  });
  expect(rows[1]?.ledger.earlyShortfall).toBe(400);
  expect(rows[1]?.earnings).toBe(1000);
  expect(rows[1]?.propertyMonths?.[0]).toMatchObject({
    date: "2027-02-15", principal: 300, interest: 100, netRent: -400,
  });
  expect(rows[2]?.propertyMonths?.[0]?.netRent).toBe(0);
});

it("keeps salary unavailable before payday without property features", () => {
  const rows = projectHousehold({
    ...plan,
    startDate: "2027-01-15",
    endDate: "2027-03-15",
    retirementDate: "2027-03-15",
    accounts: [account("bank", "cash", 0)],
    work: [
      {
        memberId: "a",
        startDate,
        annualNetPay: 12000,
        annualPension: 0,
      },
    ],
    periods: [
      {
        date: "2027-02-15",
        flows: [{ date: "2027-01-30", label: "Bill", amount: -400 }],
      },
      { date: "2027-03-15", flows: [] },
    ],
  });
  expect(rows[1]?.ledger.earlyShortfall).toBe(400);
  expect(rows[1]?.earnings).toBe(1000);
});
