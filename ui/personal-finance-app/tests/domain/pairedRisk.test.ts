// @vitest-environment node
import { expect, it, vi } from "vitest";
import { execute } from "../../domain/comparisonTasks";
import { commonMarketPaths } from "../../domain/pairedRisk";
import { retirementStopScenarios } from "../../domain/retirementProjectionRange";
import { retirementRiskPlan } from "../../domain/retirementRisk";
import { scenarioProjection } from "../../domain/scenarioComparison";
import { plan } from "../fixtures/retirementRisk";
import { stopInput } from "../fixtures/retirementStop";

const mix = { stocks: 60, cash: 0, cashRate: 0 };
const run = (
  scenario: Parameters<typeof commonMarketPaths>[0] = plan,
  baseline = plan,
  trials = 12,
  signal = new AbortController().signal,
) =>
  execute("pairedRisk", { baseline, scenario, mix, trials }, signal, vi.fn());

it("shares market years between plans and distinguishes both one-sided outcomes", async () => {
  const ample = { ...plan, annualSpending: 0 };
  const unaffordable = { ...plan, annualSpending: 1200000 };
  expect(await run(ample, ample)).toMatchObject({
    both: 12,
    onlyBase: 0,
    onlyScenario: 0,
    neither: 0,
  });
  expect(await run(ample, unaffordable)).toMatchObject({ onlyScenario: 12 });
  expect(await run(unaffordable, ample)).toMatchObject({ onlyBase: 12 });
  expect(await run(unaffordable, unaffordable)).toMatchObject({ neither: 12 });
  expect(
    await run(
      { ...plan, annualSpending: 3300 },
      { ...plan, annualSpending: 3300 },
      100,
    ),
  ).toMatchObject({ onlyBase: 0, onlyScenario: 0 });
});

it("keeps early bills unfunded even when take-home arrives later on the statement", async () => {
  const input = stopInput();
  input.facts.plannedFlows = [
    { date: "2027-02-10", label: "Bill", amount: -300, accountId: "cash" },
  ];
  const { retired } = retirementStopScenarios(input);
  const payroll = {
    ...retirementRiskPlan(retired, input.assumption, input.endDate),
    work: [
      {
        memberId: "a",
        startDate: retired.startDate,
        endDate: input.endDate,
        annualNetPay: 12000,
        annualPension: 0,
      },
    ],
  };
  const early = { ...payroll, shortfallBorrowingRate: 0.07 };
  const sameDay = {
    ...early,
    periods: early.periods.map((period) => ({
      ...period,
      flows: period.flows.map((f) => ({ ...f, date: period.date })),
    })),
  };
  expect(scenarioProjection(early).rows[1]?.shortfall).toBe(200);
  expect(scenarioProjection(sameDay).summary.shortfall).toBeUndefined();
  const dates = await execute(
    "timelines",
    { baseline: sameDay, scenario: early, earliest: early.startDate },
    new AbortController().signal,
    vi.fn(),
  );
  expect(dates.before).toEqual({
    full: "2027-03-31",
    coast: "2027-03-31",
    shockGap: undefined,
  });
  expect(dates.after).toEqual({
    full: null,
    coast: null,
    shockGap: "2027-02-28",
  });
  expect(await run(early, sameDay)).toMatchObject({ onlyBase: 12 });
});

it("applies nominal assumptions once and skips a statement on the opening date", () => {
  const withOpening = {
    ...plan,
    periods: [plan.startDate, "2027-01-01", "2027-02-01"].map((date) => ({
      date,
      flows: [],
    })),
  };
  const paths = commonMarketPaths(withOpening, mix, 2).paths;
  const adjusted = commonMarketPaths(
    { ...withOpening, marketAssumptions: { inflation: 0.04, fee: 0.01 } },
    mix,
    2,
  ).paths;
  expect(adjusted[0]).toHaveLength(3);
  expect(adjusted[0]?.[0]).toBeUndefined();
  for (const i of [1, 2]) {
    const nominal = Number(adjusted[0]?.[i]);
    const real = Number(paths[0]?.[i]);
    expect((1 + nominal) ** 12).toBeCloseTo((1 + real) ** 12 * 1.04 - 0.01, 9);
  }
});
it("requires matching periods, sensible sample sizes and a live request", async () => {
  await expect(run({ ...plan, endDate: "2030-01-01" })).rejects.toThrow(
    /matching/,
  );
  await expect(run({ ...plan, periods: [] })).rejects.toThrow(/matching/);
  await expect(
    run(
      { ...plan, periods: [{ date: "2027-01-01", flows: [] }] },
      { ...plan, periods: [{ date: "2027-02-01", flows: [] }] },
    ),
  ).rejects.toThrow(/matching/);
  for (const marketAssumptions of [
    { inflation: 0.03, fee: 0 },
    { inflation: 0, fee: 0.01 },
  ]) {
    await expect(run({ ...plan, marketAssumptions })).rejects.toThrow(
      /inflation and fee/,
    );
  }
  await expect(run(plan, plan, 5001)).rejects.toThrow(/simulation count/);
  await expect(run(plan, plan, 10, AbortSignal.abort())).rejects.toThrow();
});

it("extends only the final job when an extra pay statement funds retirement", async () => {
  const periods = ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"].map(
    (date) => ({ date, flows: [], spending: 100 }),
  );
  const trial = {
    ...plan,
    accounts: [
      ...plan.accounts.map((a) => ({ ...a, balance: 0 })),
      {
        ...plan.accounts[0],
        id: "home",
        name: "Home",
        kind: "property" as const,
        balance: 0,
        annualRealReturn: 0,
        taxRate: 0,
        feeRate: 0,
        accessibleFrom: null,
      },
    ],
    retirementDate: "2027-02-28",
    endDate: "2027-04-30",
    periods,
    properties: [
      {
        id: "home",
        mortgageIds: [],
        basis: 0,
        share: 1,
        owners: [],
        history: [
          {
            date: "2020-01-01",
            use: "home" as const,
            rent: 0,
            management: 0,
            vacancy: 0,
            repairs: 0,
            insurance: 0,
          },
        ],
      },
    ],
    work: [
      {
        memberId: "a",
        startDate: plan.startDate,
        endDate: "2027-02-28",
        annualPension: 0,
        annualNetPay: 2400,
      },
    ],
  };
  const input = {
    baseline: trial,
    scenario: { ...trial, work: [] },
    earliest: "2027-02-01",
  };
  const dates = await execute(
    "timelines",
    input,
    new AbortController().signal,
    vi.fn(),
  );
  expect(dates.before).toEqual({
    full: "2027-03-31",
    coast: null,
    // January leaves £100 invested. The retirement shock leaves only £75 for February.
    shockGap: "2027-02-28",
  });
  expect(dates.after.full).toBeNull();
  await expect(
    execute(
      "timelines",
      { ...input, scenario: plan },
      new AbortController().signal,
      vi.fn(),
    ),
  ).rejects.toThrow(/dated statements/);
});

it("does not report a covered fall outside the forecast return periods", async () => {
  const periods = [plan.startDate, "2027-01-01"].map((date) => ({
    date,
    flows: [],
  }));
  const input = { ...plan, periods, endDate: "2027-01-15" };
  const dates = await execute(
    "timelines",
    {
      baseline: input,
      scenario: { ...input, retirementDate: plan.startDate },
      earliest: plan.startDate,
    },
    new AbortController().signal,
    vi.fn(),
  );
  expect(dates.before.shockGap).toBeNull();
  expect(dates.after.shockGap).toBeNull();
});
