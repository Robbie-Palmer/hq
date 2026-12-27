// @vitest-environment node

import type { HouseholdPlan, PlanAccount } from "finance-portfolio";
import { createSalaryBreakdownCalculator } from "finance-tax-rules/historical-salary";
import { JobMoveScenarioSchema } from "personal-finance-contracts/job-move-scenarios";
import {
  type HouseholdScenario,
  HouseholdScenarioSchema,
  type TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { describe, expect, it } from "vitest";
import { householdWorkPlan } from "../../domain/householdScenario";
import { scenarioProjection } from "../../domain/scenarioComparison";
import { fourDayPay, scenarioTaxes } from "../../domain/scenarioTaxes";

const startDate = "2027-01-01";
const endDate = "2027-07-01";
const account: PlanAccount = {
  id: "bank",
  name: "Cash",
  balance: 2000,
  kind: "cash",
  annualRealReturn: 0,
  accessibleFrom: startDate,
  taxRate: 0,
  feeRate: 0,
};
const plan: HouseholdPlan = {
  startDate,
  endDate,
  retirementDate: endDate,
  annualSpending: 12000,
  annualInflation: 0,
  withdrawalRate: 0.04,
  accounts: [
    account,
    {
      ...account,
      id: "pot",
      kind: "pension",
      accessibleFrom: "2040-01-01",
      balance: 0,
    },
  ],
  withdrawalOrder: ["bank", "pot"],
  work: [],
  flows: [{ date: "2027-03-01", label: "Wedding", amount: -300 }],
};
const s: HouseholdScenario = {
  id: "s",
  name: "Family",
  currency: "GBP",
  annualSpending: 12000,
  endDate,
  members: [
    {
      memberId: "a",
      monthlyTakeHome: 1000,
      monthlyPension: 100,
      pensionAccountId: "pot",
      monthlyLaterIncome: 0,
      stopDate: "2027-06-01",
    },
    {
      memberId: "b",
      monthlyTakeHome: 500,
      monthlyPension: 0,
      monthlyLaterIncome: 0,
      stopDate: endDate,
    },
  ],
};
const leave: TimelineEvent = {
  kind: "break",
  id: "gap",
  label: "Leave",
  memberId: "a",
  date: "2027-03-05",
  through: "2027-04-15",
};
const reduced: TimelineEvent = {
  kind: "work",
  id: "role",
  label: "Half time",
  date: "2027-05-01",
  memberId: "a",
  monthlyTakeHome: 500,
  monthlyPension: 40,
};
const childcare: TimelineEvent = {
  kind: "cost",
  id: "child",
  label: "Childcare",
  date: "2027-04-01",
  through: "2027-05-01",
  amount: 100,
};

describe("scenario timeline", () => {
  it("reconciles two jobs, a break, the existing wedding, childcare and staggered retirement in monthly order", () => {
    const trial = HouseholdScenarioSchema.parse({
      ...s,
      events: [childcare, reduced, leave],
    });
    const result = scenarioProjection(householdWorkPlan(plan, trial));
    expect(
      result.rows.map((r) => [
        r.earnings,
        r.balances.bank,
        r.balances.pot,
        r.shortfall,
      ]),
    ).toEqual([
      [0, 2000, 0, 0],
      [1500, 2500, 100, 0],
      [500, 1700, 100, 0],
      [500, 1100, 100, 0],
      [1000, 1000, 140, 0],
      [500, 500, 140, 0],
      [0, 0, 140, 500],
    ]);
    expect(result.summary).toMatchObject({
      spending: 6500,
      bridgeGap: 500,
      shortfall: endDate,
      firstCashGap: endDate,
    });
    expect(
      scenarioProjection(householdWorkPlan(plan, s)).summary,
    ).toMatchObject({ netWorth: 2600, spending: 6300 });
    expect(plan.flows).toHaveLength(1);
  });
  it("resumes a paused role and switches to net contract income without adding turnover", () => {
    const result = scenarioProjection(
      householdWorkPlan(plan, {
        ...s,
        events: [
          { ...leave, through: "2027-03-01" },
          {
            kind: "consultancy",
            id: "contract",
            label: "Consulting",
            date: "2027-05-01",
            memberId: "a",
            dayRate: 500,
            daysPerWeek: 5,
            weeksOff: 6,
            annualCosts: 1000,
            directorSalary: 12570,
            jurisdiction: "england-and-northern-ireland",
            monthlyPension: 250,
          },
        ],
      }),
    );
    expect(result.rows[3]).toMatchObject({
      earnings: 1500,
      pensionContributions: 100,
    });
    expect(result.rows[4]?.earnings).toBeGreaterThan(4000);
    expect(result.rows[4]?.earnings).toBeLessThan(500 + (500 * 230) / 12);
    expect(result.rows[4]?.pensionContributions).toBe(250);
    expect(result.rows[5]?.earnings).toBe(500);
  });
});
it("keeps the other earner during a saved job gap and rejects stale job links", () => {
  const job = JobMoveScenarioSchema.parse({
    id: "role",
    name: "New job",
    employmentStatus: "employed",
    householdMemberId: "a",
    transitionDate: "2027-03-01",
    roleStartDate: "2027-04-01",
    employer: "Example",
    baseGrossPay: 30000,
    currency: "GBP",
    jurisdiction: "Ireland", // Use the explicit take-home amount outside the PAYE model.
    annualTakeHomeOverride: 24000,
    destinationAccountId: "bank",
    replacedRecurringFlowIds: ["salary"],
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
  });
  const timeline = HouseholdScenarioSchema.parse({
    ...s,
    events: [
      {
        kind: "job",
        id: "switch",
        memberId: "a",
        jobId: job.id,
        date: job.transitionDate,
        label: job.name,
      },
    ],
  });
  const trial = scenarioProjection(householdWorkPlan(plan, timeline, [job]));
  expect(trial.rows.map((r) => r.earnings)).toEqual([
    0, 1500, 500, 2500, 2500, 500, 0,
  ]);
  expect(() => householdWorkPlan(plan, timeline, [])).toThrow(
    /Job changed or missing/,
  );
});

it("distinguishes cash depletion from borrowing and accrues interest on prior shortfalls", () => {
  const trial = scenarioProjection({
    ...plan,
    flows: [],
    shortfallBorrowingRate: 0.07,
    accounts: [account, { ...account, id: "isa", kind: "isa", balance: 2000 }],
    withdrawalOrder: ["bank", "isa"],
  });
  expect(trial.summary).toMatchObject({
    firstCashGap: "2027-03-01",
    shortfall: "2027-06-01",
  });
  expect(trial.rows[5]?.shortfallDebt).toBe(1000);
  expect(trial.summary.peakDebt).toBeCloseTo(2005.65, 2);
});

it("counts only months worked and distinguishes missing payroll from zero tax", () => {
  const trial = { ...s, events: [leave, reduced] };
  const projection = scenarioProjection(householdWorkPlan(plan, trial));
  const pay = {
    id: "a",
    annualTakeHome: 12000,
    annualPension: 1200,
    annualEmployeePension: 0,
    pensionMethod: "none",
    annualGrossSalary: 12000,
    jurisdiction: "england-and-northern-ireland" as const,
  };
  const date = "2026-12-17";
  // A earns in February and has manual net pay in May. B works February to June.
  expect(scenarioTaxes(projection, trial, [], [pay], date)).toMatchObject({
    known: 1,
    missing: 6,
    personal: 0,
    ni: 0,
  });
  expect(fourDayPay(pay, date)).toEqual({
    monthlyTakeHome: 800,
    monthlyPension: 80,
  });
  expect(fourDayPay({ ...pay, pensionMethod: null }, date)).toBeUndefined();
});

it("keeps credits with their claimant and avoids duplicating a replacement pension", () => {
  const forecast = {
    startDate: "2045-01-01",
    annualNet: 12000,
    source: "Estimate",
    working: true,
  };
  const credit = { from: "2027-03-01", through: "2027-04-30" };
  const base = {
    ...plan,
    statePensions: s.members.map((m) => ({
      ...forecast,
      memberId: m.memberId,
      name: m.memberId,
    })),
  };
  const withLeave = householdWorkPlan(base, {
    ...s,
    events: [{ ...leave, niCredits: credit }],
  });
  expect(withLeave.statePensions?.map((p) => p.creditPeriods)).toEqual([
    [credit],
    undefined,
  ]);
  const override = householdWorkPlan(base, {
    ...s,
    members: s.members.map((m) =>
      m.memberId === "a"
        ? { ...m, laterIncomeDate: endDate, monthlyLaterIncome: 120 }
        : m,
    ),
  });
  expect(override.statePensions?.map((p) => p.memberId)).toEqual(["b"]);
});
it("rejects a job after retirement, a role change during the transition and a missing contribution destination", () => {
  const job = JobMoveScenarioSchema.parse({
    id: "later",
    name: "Later",
    employmentStatus: "employed",
    householdMemberId: "a",
    transitionDate: "2027-02-01",
    roleStartDate: "2027-04-01",
    employer: "Example",
    baseGrossPay: 30000,
    currency: "GBP",
    jurisdiction: "Ireland",
    annualTakeHomeOverride: 20000,
    employerPensionRate: 0.1,
    employerPensionBasis: "grossPay",
    pensionAccountId: "pot",
    destinationAccountId: "bank",
    replacedRecurringFlowIds: ["salary"],
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
  });
  const event: TimelineEvent = {
    kind: "job",
    jobId: job.id,
    date: job.transitionDate,
    memberId: "a",
    id: "switch",
    label: job.name,
  };
  expect(() =>
    householdWorkPlan(
      plan,
      { ...s, events: [event, { ...reduced, date: "2027-03-01" }] },
      [job],
    ),
  ).toThrow(/overlaps/);
  expect(() =>
    householdWorkPlan(plan, { ...s, events: [event] }, [
      { ...job, roleStartDate: "2027-06-03" },
    ]),
  ).toThrow(/before retirement/);
  expect(() =>
    householdWorkPlan(
      plan,
      {
        ...s,
        events: [event],
        members: s.members.map((m) => ({
          ...m,
          monthlyPension: 0,
          pensionAccountId: undefined,
        })),
      },
      [job],
    ),
  ).toThrow(/Select a pension/);
});

it("counts pension relief only in the months that funded a contribution", () => {
  const date = "2026-12-01";
  const quote = createSalaryBreakdownCalculator(date, "wales", {
    pensionMethod: "salary-sacrifice",
    annualEmployeePension: 0,
    annualEmployerPension: 1200,
  })?.(25000);
  if (!quote) throw new Error("Missing payroll fixture");
  const pay = {
    id: "a",
    annualTakeHome: quote.takeHomePayPence / 100,
    annualGrossSalary: 25000,
    annualEmployeePension: 0,
    annualEmployerPension: 1200,
    pensionMethod: "salarySacrifice",
    jurisdiction: "wales" as const,
  };
  const timeline = {
    ...s,
    events: [leave],
    members: s.members.map((m) =>
      m.memberId === "a"
        ? {
            ...m,
            monthlyTakeHome: Math.round(quote.takeHomePayPence / 12) / 100,
          }
        : m,
    ),
  };
  const base = householdWorkPlan({ ...plan, annualSpending: 1200 }, timeline);
  const target = {
    id: "pot",
    cost: 80,
    pension: { memberId: "a", gross: 100, claimedRelief: 10 },
  };
  const savingPolicy = {
    start: startDate,
    cashIds: ["bank"],
    reserve: 0,
    budget: 80,
    targets: [target],
  };
  const projection = scenarioProjection({ ...base, savingPolicy });
  const before = scenarioTaxes(
    scenarioProjection(base),
    timeline,
    [],
    [pay],
    date,
  );
  const after = scenarioTaxes(projection, timeline, [], [pay], date);
  expect(before.personal).toBeGreaterThan(20);
  expect(after.known).toBe(2);
  expect(before.personal - after.personal).toBeCloseTo(20);
  const sacrifice = {
    ...target,
    pension: { memberId: "a", gross: 100, sacrifice: 1200 },
  };
  const adjusted = scenarioTaxes(
    scenarioProjection({
      ...base,
      savingPolicy: { ...savingPolicy, targets: [sacrifice] },
    }),
    timeline,
    [],
    [pay],
    date,
  );
  expect(adjusted.known).toBe(2);
  expect(adjusted.personal).toBeLessThan(before.personal);
  expect(adjusted.ni).toBeLessThan(before.ni);
  expect(
    fourDayPay({ ...pay, unsupportedPayroll: true }, date),
  ).toBeUndefined();
});

it("resumes the last saved pay after a break spanning the opening balance", () => {
  const base = { ...plan, startDate: "2027-03-31", flows: [] };
  const trial = householdWorkPlan(base, {
    ...s,
    events: [leave, { ...reduced, date: "2027-02-01" }],
  });
  expect(trial.work.filter((w) => w.memberId === "a")).toEqual([
    expect.objectContaining({
      startDate: "2027-05-01",
      endDate: "2027-06-01",
      annualNetPay: 6000,
      annualPension: 480,
    }),
  ]);
});

describe("home moves", () => {
  const cash = { ...account, balance: 100000 };
  const home: PlanAccount = {
    ...account,
    id: "home",
    name: "Original home",
    kind: "property",
    balance: 200000,
    accessibleFrom: null,
  };
  const loan: PlanAccount = {
    ...account,
    id: "mortgage",
    name: "Home loan",
    kind: "debt",
    balance: -140000,
    isMortgage: true,
    accessibleFrom: null,
  };
  const use = {
    date: "2015-01-01",
    use: "home" as const,
    rent: 0,
    management: 0,
    vacancy: 0,
    repairs: 0,
    insurance: 0,
  };
  const property = {
    id: home.id,
    basis: 150000,
    share: 1,
    mortgageIds: [loan.id],
    owners: [{ memberId: "a", income: 0, laterIncome: 0, share: 100 }],
    history: [use],
  };
  const payment = (date: string) => ({
    date,
    debtId: loan.id,
    amount: -600,
    principal: 200,
    label: "Mortgage",
  });
  const periods = [
    { date: startDate, flows: [] },
    { date: "2027-02-28", flows: [payment("2027-02-10")] },
    { date: "2027-03-31", flows: [payment("2027-03-10")] },
    { date: "2027-04-30", flows: [payment("2027-04-10")] },
    { date: "2027-05-31", flows: [payment("2027-05-10")] },
  ];
  const base: HouseholdPlan = {
    ...plan,
    accounts: [cash, home, loan],
    annualSpending: 0,
    properties: [property],
    flows: [],
    periods,
    withdrawalOrder: [cash.id],
  };
  const members = s.members.map((member) => ({
    ...member,
    monthlyPension: 0,
    pensionAccountId: undefined,
    monthlyTakeHome: 0,
  }));
  const move = {
    ...s,
    members,
    events: [
      {
        id: "relocate",
        label: "Move home",
        kind: "move" as const,
        date: "2027-03-15",
        propertyId: home.id,
        cashId: cash.id,
        salePrice: 130000,
        replacementPrice: 0,
        fees: 1000,
        tax: 500,
      },
    ],
  };

  it("settles after the statement mortgage payment and removes later payments", () => {
    const result = scenarioProjection(
      householdWorkPlan(
        { ...base, accounts: [{ ...cash, balance: 20000 }, home, loan] },
        move,
      ),
    );
    const sale = result.rows[2];
    expect(sale).toMatchObject({
      date: "2027-03-31",
      saleFunding: [
        {
          loan: 139600,
          negativeEquity: 9600,
          cashRequired: 11100,
          gap: 0,
        },
      ],
      balances: { bank: 7700, home: 0, mortgage: 0 },
      tax: 500,
      fees: 1000,
    });
    expect(sale?.ledger.movements.map((entry) => entry.kind)).toEqual([
      "instalment",
      "release",
    ]);
    expect(result.rows[3]).toMatchObject({
      balances: { mortgage: 0, home: 0 },
    });
    expect(result.rows[3]?.instalments).toBeUndefined();
    expect(result.plan.periods?.[3]?.flows).toEqual([]);
    expect(base.periods?.[3]?.flows).toHaveLength(1);
  });

  it("settles every linked mortgage when the home has no property profile", () => {
    const secondLoan = {
      ...loan,
      id: "second-mortgage",
      name: "Second home loan",
      balance: -20000,
    };
    const unprofiled: HouseholdPlan = {
      ...base,
      accounts: [cash, home, loan, secondLoan],
      properties: undefined,
      periods: base.periods?.map((period, index) => ({
        ...period,
        flows:
          index === 0
            ? [...period.flows]
            : [
                ...period.flows,
                {
                  ...payment(period.date),
                  debtId: secondLoan.id,
                  amount: -150,
                  principal: 100,
                },
              ],
      })),
    };
    const result = scenarioProjection(
      householdWorkPlan(unprofiled, move, [], {
        [home.id]: [loan.id, secondLoan.id],
      }),
    );
    expect(result.rows[2]).toMatchObject({
      balances: { home: 0, mortgage: 0, "second-mortgage": 0 },
      saleFunding: [{ loan: 159400 }],
    });
    expect(result.rows[3]?.instalments).toBeUndefined();
    expect(result.plan.periods?.[3]?.flows).toEqual([]);
  });

  it("pays rent on actual statements when the move does not buy a replacement", () => {
    const event = move.events?.[0];
    if (event?.kind !== "move") throw new Error("Missing move event");
    const result = scenarioProjection(
      householdWorkPlan(base, {
        ...move,
        events: [{ ...event, monthlyRent: 1000 }],
      }),
    );

    expect(
      result.plan.flows
        .filter((flow) => flow.label === "Move home rent")
        .map((flow) => [flow.date, flow.amount]),
    ).toEqual([
      ["2027-03-31", -1000],
      ["2027-04-30", -1000],
      ["2027-05-31", -1000],
    ]);
    expect(
      result.rows
        .slice(2)
        .map(
          (row) =>
            row.ledger.movements.find(
              (movement) => movement.label === "Move home rent",
            )?.amount,
        ),
    ).toEqual([-1000, -1000, -1000]);
  });

  it("stops rent when the household moves again", () => {
    const event = move.events?.[0];
    if (event?.kind !== "move") throw new Error("Missing move event");
    const secondHome = {
      ...home,
      id: "second-home",
      name: "Second home",
      balance: 100000,
    };
    const result = householdWorkPlan(
      { ...base, accounts: [...base.accounts, secondHome] },
      {
        ...move,
        events: [
          { ...event, monthlyRent: 1000 },
          {
            ...event,
            id: "second-move",
            label: "Move again",
            date: "2027-05-15",
            propertyId: secondHome.id,
            salePrice: 100000,
            monthlyRent: 750,
          },
        ],
      },
    );

    expect(
      result.flows
        .filter((flow) => flow.label.endsWith(" rent"))
        .map((flow) => [flow.date, flow.label, flow.amount]),
    ).toEqual([
      ["2027-03-31", "Move home rent", -1000],
      ["2027-04-30", "Move home rent", -1000],
      ["2027-05-31", "Move again rent", -750],
    ]);
  });

  it("keeps a let home and its mortgage until its recorded sale", () => {
    const originalMove = move.events?.[0];
    if (originalMove?.kind !== "move") throw new Error("Missing move event");
    const trial: HouseholdScenario = {
      ...move,
      events: [
        {
          ...originalMove,
          retain: true,
          replacementPrice: 80000,
          salePrice: 0,
        },
      ],
      propertyChanges: [
        {
          ...use,
          propertyId: home.id,
          date: "2027-03-01",
          use: "rental",
          rent: 1000,
          saleFees: 0,
        },
        {
          ...use,
          propertyId: home.id,
          date: "2027-04-01",
          use: "sell",
          saleFees: 1000,
        },
      ],
    };
    const result = scenarioProjection(
      householdWorkPlan(base, HouseholdScenarioSchema.parse(trial)),
    );
    expect(result.rows[2]?.balances).toMatchObject({
      home: 200000,
      "replacement:relocate": 80000,
      mortgage: -139600,
    });
    expect(result.rows[3]?.balances).toMatchObject({
      home: 0,
      "replacement:relocate": 80000,
      mortgage: 0,
    });
    expect(result.rows[3]?.propertyMonths?.[0]).toMatchObject({
      sale: true,
      loan: 139400,
    });
    expect(base.accounts).toHaveLength(3);
    expect(base.properties?.[0]?.history).toEqual([use]);
  });

  it("rejects expired, scoped, conflicting and mismatched moves", () => {
    const run = (scenario: HouseholdScenario, input = base) =>
      householdWorkPlan(input, scenario);
    expect(() =>
      run({
        ...move,
        events: move.events?.map((event) => ({
          ...event,
          date: startDate,
        })),
      }),
    ).toThrow(/after the opening balances/);
    expect(() => run({ ...move, scopeMemberId: "a" })).toThrow(
      /household view/,
    );
    expect(
      HouseholdScenarioSchema.safeParse({ ...move, scopeMemberId: "a" })
        .success,
    ).toBe(false);
    expect(() =>
      run({
        ...move,
        events: move.events?.map((event) => ({
          ...event,
          date: "2027-06-01",
        })),
      }),
    ).toThrow(/forecast statement/);
    expect(() =>
      run(move, {
        ...base,
        periods: base.periods?.map((period, index) =>
          index === 1
            ? {
                ...period,
                flows: [
                  ...period.flows,
                  {
                    date: period.date,
                    amount: 0,
                    label: "Existing sale",
                    housingRelease: {
                      id: "existing",
                      date: period.date,
                      sourcePropertyAccountId: home.id,
                      destinationAccountId: cash.id,
                      grossProceeds: 200000,
                      retainedHousingValue: 0,
                      tax: 0,
                      fees: 0,
                      liabilitySettlements: [],
                    },
                  },
                ],
              }
            : period,
        ),
      }),
    ).toThrow(/already has a sale/);
    expect(() =>
      run(
        {
          ...move,
          events: move.events?.map((event) => ({
            ...event,
            mortgageId: "other",
          })),
        },
        { ...base, accounts: [...base.accounts, { ...loan, id: "other" }] },
      ),
    ).toThrow(/mortgage linked/);
  });
});
