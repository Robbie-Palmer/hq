import { forecastMonths, projectHousehold } from "finance-portfolio";
import { HouseholdScenarioSchema } from "personal-finance-contracts/planner-drafts";
import { expect, it } from "vitest";
import { execute, type Input } from "../../domain/comparisonTasks";
import { householdWorkPlan } from "../../domain/householdScenario";
import { workChanges } from "../../domain/jointStudy";
import { scenarioProjection } from "../../domain/scenarioComparison";
import { plan } from "../fixtures/retirementRisk";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected a qualifying result");
  return value;
}

const members = ["a", "b"].map((memberId) => ({
  memberId,
  stopDate: plan.retirementDate,
  pensionAccountId: memberId,
  monthlyTakeHome: 2000,
  monthlyPension: 100,
  monthlyLaterIncome: 0,
}));
const base = {
  ...plan,
  accounts: [
    ...plan.accounts,
    ...members.map(({ memberId }) => ({
      ...required(plan.accounts[0]),
      id: memberId,
      kind: "pension" as const,
      balance: 0,
      accessibleFrom: "2047-01-01",
    })),
  ],
};
const scenario: Input<"joint">["scenario"] = {
  id: "s",
  currency: "GBP",
  name: "Together",
  endDate: plan.endDate,
  annualSpending: plan.annualSpending,
  members,
  events: [
    {
      id: "bill",
      date: "2027-05-01",
      kind: "cost",
      label: "Travel",
      amount: 500,
    },
  ],
};
const input: Input<"joint"> = {
  scenario,
  plan: householdWorkPlan(base, scenario),
  today: "2026-12-17",
  start: "2027-02-01",
  first: "2027-10-01",
  last: "2028-01-01",
  objective: "leastWork",
  mix: { stocks: 100, cash: 0, cashRate: 0 },
  settings: {
    reserveMonths: 0,
    monthlyBudget: 0,
    essentialMonthly: 100,
    minimumSuccess: 90,
  },
  cashIds: [],
  people: members.map(({ memberId }) => ({
    memberId,
    name: memberId,
    gross: 30000,
    hours: "100,80,80",
    pensions: "5,10",
    employerPercent: 3,
    jurisdiction: "england-and-northern-ireland",
    method: memberId === "a" ? "salary-sacrifice" : "net-pay",
    policy:
      memberId === "a"
        ? {
            kind: "matching",
            basis: "gross-pay",
            tiers: [
              {
                employeeRateUpToBasisPoints: 600,
                matchRatioBasisPoints: 10000,
              },
            ],
            schemeMinimumRateBasisPoints: 0,
          }
        : undefined,
  })),
};
const run = (args: Input<"joint">) =>
  execute(
    "joint",
    structuredClone(args),
    new AbortController().signal,
    () => {},
  );

it("compares both payrolls and reproduces the selected balances from a saved scenario", async () => {
  const result = await run(input);
  expect(result.patterns).toBe(16);
  expect(result.check?.chosen.trials).toBe(1000);
  const best = required(result.rows[0]);
  expect(best.date).toBe(input.first);
  expect(best.pattern.map((p) => p.hours)).toEqual([80, 80]);
  const row = required(
    result.rows.find((r) =>
      r.pattern.every((p) => p.hours === 80 && p.pension === 10),
    ),
  );
  expect(
    row.pattern.map((p) => [p.gross, p.employee, p.employer, p.monthlyPension]),
  ).toEqual([
    [24000, 2400, 1440, 320],
    [24000, 2400, 720, 260],
  ]);
  expect(required(row.pattern[0]).monthlyTakeHome).toBeGreaterThan(
    required(row.pattern[1]).monthlyTakeHome,
  );
  const change = workChanges(scenario, input.start, row);
  const saved = HouseholdScenarioSchema.parse(
    JSON.parse(JSON.stringify({ ...scenario, ...change })),
  );
  expect(workChanges(saved, input.start, row)).toEqual(change);
  const replay = householdWorkPlan(base, saved);
  expect(replay.flows).toEqual(input.plan.flows);
  const rows = projectHousehold(replay);
  expect(rows[1]?.earnings).toBe(4000);
  expect(rows[2]?.pensionContributions).toBe(580);
  expect(rows.findLast((r) => r.date < row.date)?.accessible).toBe(
    row.accessible,
  );
  expect(rows.find((r) => r.date === row.date)).toMatchObject({
    earnings: 0,
    pensionContributions: 0,
  });
  expect(scenario.events).toHaveLength(1);
});

it("preserves another worker's stop and rejects conflicting payroll events", async () => {
  const revised = {
    ...scenario,
    events: [
      ...(scenario.events ?? []),
      {
        kind: "break" as const,
        id: "gap",
        memberId: "b",
        label: "Time off",
        date: "2027-03-01",
        through: "2027-04-01",
      },
    ],
  };
  const request = {
    ...input,
    scenario: revised,
    plan: householdWorkPlan(base, revised),
  };
  await expect(run(request)).rejects.toThrow(/other work changes/);
  const result = await run({ ...request, people: input.people.slice(0, 1) });
  const row = required(result.rows[0]);
  const update = workChanges(revised, input.start, row);
  expect(update.members[1]).toEqual(members[1]);
  expect(update.events).toEqual(expect.arrayContaining(revised.events));
  expect(
    projectHousehold(
      householdWorkPlan(base, { ...revised, ...update }),
    ).findLast((r) => r.date < row.date)?.accessible,
  ).toBe(row.accessible);
});

it("tests both retirement orders, stops pay separately and screens annual contributions", async () => {
  const result = await run({
    ...input,
    first: "2027-04-01",
    gap: 6,
    people: input.people.map((p) => ({
      ...p,
      gross: 100000,
      hours: "100",
      pensions: "5,80",
    })),
  });
  expect(result.skipped).toHaveLength(2);
  expect(result.rows.map((r) => r.pattern.map((c) => c.earlier))).toEqual(
    expect.arrayContaining([
      [0, 0],
      [0, 6],
      [6, 0],
    ]),
  );
  for (const row of result.rows.filter((r) =>
    r.pattern.some((c) => c.earlier),
  )) {
    const update = workChanges(scenario, input.start, row);
    expect(update.members.map((m) => m.stopDate).sort()).toEqual([
      "2027-04-01",
      "2027-10-01",
    ]);
    const rows = projectHousehold(
      householdWorkPlan(base, { ...scenario, ...update }),
    );
    expect(rows.find((r) => r.date === "2027-04-01")?.earnings).toBeCloseTo(
      row.pattern.find((c) => !c.earlier)?.monthlyTakeHome ?? 0,
    );
    expect(rows.find((r) => r.date === "2027-10-01")?.earnings).toBe(0);
    expect(row.workMonths).toBe(10);
  }
});

it("replays dated pay, spending events and later income at the same statement balances as the draft", async () => {
  const dated = {
    ...base,
    endDate: "2028-02-28",
    periods: forecastMonths({ ...base, endDate: "2028-02-28" }).map((m) => ({
      date: m.slice(0, 7) + "-20",
      flows: [],
    })),
  };
  const draft = {
    ...scenario,
    endDate: dated.endDate,
    members: members.map((m) => ({
      ...m,
      monthlyLaterIncome: 75,
      laterIncomeDate: "2027-06-01",
    })),
  };
  const people = input.people.map((p) => ({
    ...p,
    annualOtherDeductions: 1200,
    annualPensionablePayPence: 3000000,
    hours: "80",
    pensions: "5",
  }));
  const result = await run({
    ...input,
    people,
    plan: householdWorkPlan(dated, draft),
    scenario: draft,
  });
  const row = required(result.rows[0]);
  const applied = { ...draft, ...workChanges(draft, input.start, row) };
  const replay = scenarioProjection(householdWorkPlan(dated, applied));
  expect(replay.rows.findLast((r) => r.date < row.date)?.accessible).toBe(
    row.accessible,
  );
  expect(replay.rows.find((r) => r.date === "2027-05-20")?.spending).toBe(100);
  expect(replay.plan.flows).toContainEqual(
    expect.objectContaining({ amount: -500, date: "2027-05-20" }),
  );
  expect(replay.plan.flows).toContainEqual(
    expect.objectContaining({ amount: 75, date: "2027-06-20" }),
  );
});

it("rejects ambiguous or unsupported work combinations before sampling", async () => {
  const worker = required(input.people[0]);
  await expect(
    run({ ...input, people: [{ ...worker, unsupportedPayroll: true }] }),
  ).rejects.toThrow(/Unsupported payroll/);
  await expect(run({ ...input, people: [worker, worker] })).rejects.toThrow(
    /each worker once/,
  );
  await expect(run({ ...input, gap: 6 })).rejects.toThrow(/wide enough/);
  await expect(run({ ...input, first: input.start })).rejects.toThrow(
    /future switch/,
  );
  await expect(
    run({ ...input, people: [{ ...worker, hours: "100,0" }] }),
  ).rejects.toThrow(/Enter percentages/);
  await expect(
    run({ ...input, people: [{ ...worker, method: "" }] }),
  ).rejects.toThrow(/Check gross/);
  await expect(
    run({ ...input, people: [{ ...worker, gross: 100000, pensions: "95" }] }),
  ).rejects.toThrow(/No valid payroll/);
  await expect(
    run({
      ...input,
      people: input.people.map((p) => ({ ...p, hours: "100,80,60,40,20" })),
    }),
  ).rejects.toThrow(/64 household/);
  await expect(
    run({ ...input, plan: { ...input.plan, accounts: plan.accounts } }),
  ).rejects.toThrow(/access date/);
  await expect(
    run({
      ...input,
      plan: {
        ...input.plan,
        savingPolicy: {
          start: input.start,
          budget: 50,
          reserve: 0,
          cashIds: [],
          targets: [
            { id: "a", cost: 50, pension: { memberId: "a", gross: 75 } },
          ],
        },
      },
    }),
  ).rejects.toThrow(/extra pension saving/);
});

it.each([
  { gross: Number.NaN },
  { gross: Number.POSITIVE_INFINITY },
  { gross: 0 },
  { employerPercent: Number.NaN },
  { employerPercent: -1 },
  { employerPercent: 101 },
])("rejects invalid payroll terms %o before comparing dates", async (patch) => {
  const person = { ...required(input.people[0]), ...patch };
  await expect(run({ ...input, people: [person] })).rejects.toThrow(
    /Check gross pay/,
  );
});
