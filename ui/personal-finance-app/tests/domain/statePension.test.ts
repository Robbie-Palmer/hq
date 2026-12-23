import { type HouseholdPlan, pensionComparison } from "finance-portfolio";
import { expect, it } from "vitest";
import type { Household } from "../../domain/household";
import { pensionTrial, profilePensions } from "../../domain/statePension";

const forecast = {
  startDate: "2030-05-01",
  asOfDate: "2026-12-01",
  annualNet: 1200,
  source: "Estimate",
};
const home: Household = {
  id: "home",
  members: [
    { id: "a", displayName: "A", statePension: forecast },
    {
      id: "b",
      displayName: "B",
      statePension: { ...forecast, annualNet: 2400 },
    },
    { id: "c", displayName: "C" },
  ],
  activeScope: { kind: "household" },
};
const plan: HouseholdPlan = {
  startDate: "2030-01-01",
  retirementDate: "2030-03-01",
  endDate: "2030-07-01",
  annualInflation: 0,
  annualSpending: 1200,
  withdrawalRate: 0.04,
  flows: [],
  withdrawalOrder: ["bank"],
  accounts: [
    {
      id: "bank",
      name: "Bank",
      balance: 200,
      accessibleFrom: "2030-01-01",
      annualRealReturn: 0,
      taxRate: 0,
      feeRate: 0,
      kind: "cash",
    },
  ],
  work: [{ startDate: "2030-01-01", annualNetPay: 1200, annualPension: 0 }],
  statePensions: profilePensions(home),
};
it.each([
  ["a", 1200],
  ["b", 2400],
  ["c", 0],
] as const)("isolates the active scope for %s", (memberId, net) => {
  const selected = profilePensions({
    ...home,
    activeScope: { kind: "member", memberId },
  });
  expect(selected.reduce((n, p) => n + p.annualNet, 0)).toBe(net);
});
it("tests both paths and counts actual withdrawals before the first payment", () => {
  expect(pensionComparison(plan, plan.startDate)).toMatchObject({
    withPension: "2030-03-01",
    without: "2030-06-01",
    months: 2,
    withdrawals: 200,
  });
  expect(plan.statePensions).toHaveLength(2);
});
it("separates the opening portfolio and withdrawals after work stops", () => {
  const result = pensionComparison(
    {
      ...plan,
      work: [
        { startDate: plan.startDate, annualNetPay: 600, annualPension: 0 },
      ],
      accounts: plan.accounts.map((a) => ({ ...a, balance: 250 })),
    },
    plan.startDate,
  );
  expect(result).toMatchObject({
    withPension: "2030-03-01",
    startingPortfolio: 200,
    retirementWithdrawals: 200,
    retirementMonths: 5,
  });
});
it("does not use a locked pension to bridge the gap", () => {
  const locked = {
    ...plan,
    accounts: plan.accounts.map((a) => ({
      ...a,
      kind: "pension" as const,
      accessibleFrom: "2030-05-01",
    })),
    work: [],
  };
  expect(pensionComparison(locked, locked.startDate).withPension).toBeNull();
});
it("reports a pre-pension gap even if work continues through the horizon", () => {
  const result = pensionComparison({ ...plan, work: [] }, plan.startDate);
  expect(result.withPension).toBeNull();
  expect(result.gap).toMatchObject({ date: "2030-04-01", shortfall: 100 });
  expect(result.pensions).toHaveLength(2);
});

const profiles: Household = {
  ...home,
  members: [
    {
      id: "a",
      displayName: "A",
      statePension: forecast,
      birthMonth: "1962-02",
    },
    {
      id: "b",
      displayName: "B",
      statePension: { ...forecast, annualNet: 2400 },
      birthMonth: "1961-12",
    },
  ],
};

it.each([
  { age: null, expected: ["2030-05-01", "2030-05-01"] },
  { age: 70, expected: ["2032-02-01", "2031-12-01"] },
  { age: 72, expected: ["2034-02-01", "2033-12-01"] },
] as const)(
  "applies the age floor to each birth month at $age",
  ({ age, expected }) => {
    const members = profilePensions(
      profiles,
      [],
      [],
      {},
      { age, paymentPercent: 75 },
    );
    expect(members.map((p) => p.startDate)).toEqual(expected);
    expect(members.map((p) => p.annualNet)).toEqual([900, 1800]);
    expect(profilePensions(profiles)).toEqual(plan.statePensions);
  },
);
it("keeps a later saved start and scales accrued rights with the forecast", () => {
  const household: Household = {
    ...profiles,
    members: [
      {
        id: "a",
        displayName: "A",
        birthMonth: "1958-11",
        statePension: { ...forecast, qualifyingYears: 22, accruedNet: 810 },
      },
    ],
  };
  const [person] = profilePensions(
    household,
    [],
    [],
    {},
    { age: 70, paymentPercent: 50 },
  );
  expect(person).toMatchObject({
    startDate: forecast.startDate,
    accruedNet: 405,
    annualNet: 600,
  });
});
it.each([
  { age: null, paymentPercent: 100, stop: "2030-03-01" },
  { age: 70, paymentPercent: 100, stop: "2030-06-01" },
  { age: null, paymentPercent: 25, stop: "2030-04-01" },
  { age: 72, paymentPercent: 0, stop: "2030-06-01" },
] as const)(
  "recomputes funded months with $paymentPercent% at $age",
  ({ age, paymentPercent, stop }) => {
    const statePensions = profilePensions(
      profiles,
      [],
      [],
      {},
      { age, paymentPercent },
    );
    const dates = pensionComparison({ ...plan, statePensions }, plan.startDate);
    expect(dates.without).toBe("2030-06-01");
    expect(dates.withPension).toBe(stop);
    if (!paymentPercent) expect(dates.pensions).toEqual([]);
  },
);

it("identifies the same binding gap even when later pension income changes", () => {
  const privatePension = {
    annualRealReturn: 0,
    taxRate: 0,
    feeRate: 0,
    id: "p",
    name: "Workplace",
    kind: "pension" as const,
    balance: 1000,
    accessibleFrom: "2030-05-01",
  };
  const result = pensionComparison(
    {
      ...plan,
      accounts: [...plan.accounts, privatePension],
      withdrawalOrder: ["bank", "p"],
    },
    plan.startDate,
  );
  expect(result).toMatchObject({
    withPension: "2030-03-01",
    without: "2030-03-01",
    previousGap: { stop: "2030-02-01", date: "2030-04-01", shortfall: 100 },
    receipts: 900,
  });
  expect(pensionComparison(plan, "2030-04-15").previousGap).toBeUndefined();
});

it("shows zero when a stressed payment rounds below one penny", () => {
  const [record] = profilePensions(
    {
      ...home,
      members: [
        {
          id: "a",
          displayName: "A",
          statePension: { ...forecast, annualNet: 0.01 },
        },
      ],
    },
    [],
    [],
    {},
    { age: null, paymentPercent: 25 },
  );
  if (!record) throw new Error("missing saved pension");
  expect(pensionTrial(record, "2026-01-01", forecast.startDate, true)).toEqual({
    startDate: forecast.startDate,
    annualNet: 0,
  });
});

it("keeps the last eligible April boundary fixed when delaying a saved pension", () => {
  const [record] = profilePensions(
    {
      ...home,
      members: [
        {
          id: "a",
          displayName: "A",
          birthMonth: "1962-04",
          statePension: {
            ...forecast,
            startDate: "2030-04-01",
            qualifyingYears: 9,
          },
        },
      ],
    },
    [{ id: "a", annualTakeHome: 12000 }],
    [],
    {},
    { age: 72, paymentPercent: 100 },
  );
  if (!record) throw new Error("missing saved pension");
  expect(pensionTrial(record, "2028-12-01", "2030-04-01", true)).toMatchObject({
    startDate: "2034-04-01",
    earned: 0,
    total: 9,
    annualNet: 0,
  });
});

it.each([
  { qualifyingYears: 10, accruedNet: 0.03, expected: 0.01 },
  { qualifyingYears: 9, accruedNet: 0.03, expected: 0 },
  { qualifyingYears: 10, accruedNet: 0.01, expected: 0 },
])(
  "checks retained accrued rights of £$accruedNet at $qualifyingYears years when the full rate rounds to zero",
  ({ qualifyingYears, accruedNet, expected }) => {
    const statePension = {
      ...forecast,
      annualNet: 0.01,
      qualifyingYears,
      accruedNet,
    };
    const household = {
      ...home,
      members: [{ id: "a", displayName: "A", statePension }],
    };
    const [record] = profilePensions(
      household,
      [],
      [],
      {},
      { age: null, paymentPercent: 25 },
    );
    if (!record) throw new Error("missing saved pension");
    expect(record.annualNet).toBe(0);
    expect(
      pensionTrial(record, forecast.asOfDate, forecast.startDate, false)
        .annualNet,
    ).toBe(expected);
    expect(
      profilePensions(household, [], [], {}, { age: null, paymentPercent: 0 }),
    ).toEqual([]);
  },
);

it.each([
  { today: "2026-04-01", earned: 1, annualNet: 1200 },
  { today: "2026-04-06", earned: 1, annualNet: 1200 },
  { today: "2026-04-07", earned: 0, annualNet: 0 },
])(
  "counts only whole tax years for a trial opened on $today",
  ({ today, earned, annualNet }) => {
    const record = {
      ...forecast,
      memberId: "a",
      name: "A",
      working: true,
      asOfDate: today,
      startDate: "2027-05-01",
      annualNet: 4200,
      qualifyingYears: 9,
    };
    expect(pensionTrial(record, today, record.startDate, true)).toMatchObject({
      annualNet,
      earned,
      total: 9 + earned,
    });
  },
);
