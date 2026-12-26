import { describe, expect, it } from "vitest";
import {
  earliestRetirement,
  type HouseholdPlan,
  projectHousehold,
  statePensionEstimate,
  statePensionEstimates,
  statePensionMonth,
  voluntaryNiComparison,
} from "../src/index";

const startDate = "2026-03-01";
const work = { startDate, annualNetPay: 1200, annualPension: 0 };
const record = {
  annualNet: 4200,
  qualifyingYears: 9,
  startDate: "2027-04-06",
  source: "NI record",
};
const base: HouseholdPlan = {
  startDate,
  retirementDate: "2027-04-01",
  endDate: "2027-05-01",
  annualInflation: 0,
  withdrawalRate: 0.04,
  annualSpending: 1200,
  statePension: record,
  work: [work],
  flows: [],
  withdrawalOrder: ["bank"],
  accounts: [
    {
      id: "bank",
      name: "Bank",
      kind: "cash",
      balance: 0,
      taxRate: 0,
      feeRate: 0,
      accessibleFrom: startDate,
      annualRealReturn: 0,
    },
  ],
};

describe("State Pension scenarios", () => {
  it("uses the later of the exact opening and record dates only for dated trials", () => {
    const opening = "2026-04-06";
    const statePension = { ...record, asOfDate: opening, startDate: "2046-05-01" };
    const plan = {
      ...base,
      startDate: opening,
      retirementDate: statePension.startDate,
      statePension,
      work: [{ ...work, startDate: opening }],
    };
    expect(statePensionEstimate(plan)?.earned).toBe(19);
    expect(statePensionEstimate(plan, "exact-date")?.earned).toBe(20);
    expect(statePensionEstimate({
      ...plan,
      statePension: { ...statePension, asOfDate: "2026-04-07" },
    }, "exact-date")?.earned).toBe(19);
  });

  it.each([
    { qualifyingYears: 8, total: 9, annualNet: 0 },
    { qualifyingYears: 9, total: 10, annualNet: 1200 },
    { qualifyingYears: 34, total: 35, annualNet: 4200 },
    { qualifyingYears: 35, total: 36, annualNet: 4200 },
  ])(
    "adds one complete year to $qualifyingYears even with concurrent jobs",
    ({ qualifyingYears, total, annualNet }) => {
      expect(
        statePensionEstimate({
          ...base,
          work: [work, work],
          statePension: { ...record, qualifyingYears },
        }),
      ).toMatchObject({ total, annualNet });
    },
  );
  it.each([
    { retirementDate: "2027-03-01" },
    { startDate: "2026-04-01" },
    { statePension: { ...record, startDate: "2027-04-05" } },
    {
      work: [
        { ...work, endDate: "2026-12-01" },
        { ...work, startDate: "2027-01-01" },
        { ...work, countsForStatePension: false },
      ],
    },
  ])("doesn't count a partial year with %o", (change) => {
    expect(statePensionEstimate({ ...base, ...change })).toMatchObject({
      earned: 0,
      annualNet: 0,
    });
  });
  it.each([
    { accruedNet: 2_100, annualNet: 2_220 },
    { accruedNet: 4_150, annualNet: 4_200 },
    { accruedNet: 4_450, annualNet: 4_450 },
  ])(
    "accrues against a personal estimate of £$accruedNet",
    ({ accruedNet, annualNet }) => {
      const statePension = { ...record, qualifyingYears: 32, accruedNet };
      expect(statePensionEstimate({ ...base, statePension })?.annualNet).toBe(
        annualNet,
      );
    },
  );
  it("recomputes entitlement for each stop date and pays once in the first pension month", () => {
    expect(earliestRetirement(base)).toEqual("2027-04-01");
    expect(
      projectHousehold(base)
        .slice(-3)
        .map((r) => r.statePension),
    ).toEqual([undefined, 100, 100]);
    expect(
      projectHousehold({ ...base, retirementDate: "2027-03-01" }).at(-1)
        ?.statePension,
    ).toBe(0);
  });
});

describe("personal State Pension records", () => {
  const saved = ["a", "b"].map((memberId) => ({
    ...record,
    memberId,
    name: memberId,
    working: true,
  }));
  it("uses only that person's paid years, with no accrual after their stop", () => {
    const plan = {
      ...base,
      statePension: undefined,
      statePensions: saved,
      work: [
        { ...work, memberId: "a", endDate: "2027-02-01" },
        { ...work, memberId: "b" },
      ],
    };
    expect(statePensionEstimates(plan).map((p) => p.annualNet)).toEqual([
      0, 1200,
    ]);
    expect(projectHousehold(plan).at(-1)?.statePension).toBe(100);
  });
  it.each([
    { working: false, asOfDate: "2026-03-01" },
    { working: true, asOfDate: "2026-10-01" },
  ])(
    "does not attribute another person's work or count years in the record again %o",
    (change) => {
      const plan = {
        ...base,
        statePension: undefined,
        statePensions: saved.map((s) => ({ ...s, ...change })),
      };
      expect(projectHousehold(plan).at(-1)?.statePension).toBe(0);
    },
  );
  it("pays two fixed forecasts once each, only after their respective start months", () => {
    const plan = {
      ...base,
      statePension: undefined,
      statePensions: saved.map((s, i) => ({
        ...s,
        qualifyingYears: undefined,
        annualNet: 1200,
        startDate: i ? "2027-05-06" : "2027-04-06",
      })),
    };
    expect(
      projectHousehold(plan)
        .slice(-3)
        .map((r) => r.statePension),
    ).toEqual([undefined, 100, 200]);
  });
  it("uses net pension income for current spending even with no cash account", () => {
    const plan = {
      ...base,
      accounts: [],
      work: [],
      withdrawalOrder: [],
      statePension: { ...record, annualNet: 1200, qualifyingYears: undefined },
    };
    expect(projectHousehold(plan).at(-1)?.shortfall).toBe(0);
  });
});

describe("Automatic State Pension month", () => {
  it.each([
    ["1954-10", undefined],
    ["1954-11", "2020-11-01"],
    ["1960-04", "2026-05-01"],
    ["1961-02", "2028-01-01"],
    ["1961-03", "2028-03-01"],
    ["1977-03", "2044-03-01"],
    ["1977-04", "2044-05-01"],
    ["1978-02", "2046-01-01"],
    ["1978-04", "2046-04-01"],
    ["1993-11", "2061-11-01"],
    ["1995-01", "2063-01-01"],
  ])("uses the later applicable pension month for %s", (birth, expected) => {
    expect(statePensionMonth(birth)?.startDate).toBe(expected);
  });
});

describe("Buying eligible empty years after work", () => {
  const plan = { ...base, retirementDate: "2026-06-01" };
  const member = {
    ...record,
    memberId: "a",
    name: "A",
    working: true,
    startDate: "2030-04-06",
  };
  it.each([
    { qualifyingYears: 8, years: 1, gain: 0 },
    { qualifyingYears: 9, years: 1, gain: 1200 },
    { qualifyingYears: 10, years: 2, gain: 240 },
    { qualifyingYears: 34, years: 2, gain: 120 },
    { qualifyingYears: 35, years: 1, gain: 0 },
  ])(
    "calculates the marginal pension for $qualifyingYears years",
    ({ qualifyingYears, years, gain }) => {
      const result = voluntaryNiComparison(
        plan,
        { ...member, qualifyingYears },
        years,
        960,
        0,
      );
      expect(result).toMatchObject({
        gain,
        year: 2027,
        available: 3,
        cost: years * 960,
        invested: years * 960,
        yearsToMatch: gain > 0 ? (years * 960) / gain : null,
      });
    },
  );
  it("compounds the same dated payments and caps years before pension age", () => {
    const result = voluntaryNiComparison(plan, member, 10, 100, 0.05);
    expect(result?.count).toBe(3);
    expect(result?.invested).toBeCloseTo(100 * (1.05 ** 2 + 1.05 + 1));
    expect(result?.base.annualNet).toBe(0);
    expect(result?.after.annualNet).toBe(1440);
  });
  it("excludes years covered by NI credits from the cost of filling gaps", () => {
    const result = voluntaryNiComparison(plan, {
      ...member,
      creditPeriods: [{from: "2027-04-01", through: "2028-03-01"}],
    }, 10, 100, 0.05);
    expect(result).toMatchObject({ year: 2028, count: 2, cost: 200, invested: 205 });
  });
  it("does not turn a fixed personal forecast into an NI record", () => {
    expect(
      voluntaryNiComparison(
        plan,
        { ...member, qualifyingYears: undefined },
        1,
        100,
        0.05,
      ),
    ).toBeUndefined();
  });
});
