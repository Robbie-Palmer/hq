import { projectHousehold } from "finance-portfolio";
import { describe, expect, it, vi } from "vitest";
import { projectRetirementCapital } from "../../domain/retirementCapital";
import { retirementStopScenarios } from "../../domain/retirementProjectionRange";
import {
  bootstrap,
  type Experiment,
  fundingStats,
  inspectTrial,
  marketSample,
  retirementRiskPlan,
  runRiskStudy,
  trialInputs,
  trialPaths,
} from "../../domain/retirementRisk";
import { marketThrough, ukMarketHistory } from "../../domain/ukMarketHistory";
import { plan } from "../fixtures/retirementRisk";
import { stopInput } from "../fixtures/retirementStop";

const horizon = { offset: 12, months: 24 };
const trial = {
  id: 1,
  observations: [
    { year: 2001, real: -0.5 },
    { year: 2002, real: 1 },
  ],
};
const simulation = {
  kind: "simulation",
  seed: 7,
  trials: 20,
  cut: 0.2,
  usePlanReturns: false,
} as const;
const mixFor = (stocks: number) => ({ stocks, cash: 0, cashRate: 0 });
const run = (experiment: Experiment, base = plan) =>
  runRiskStudy(
    base,
    mixFor(60),
    experiment,
    new AbortController().signal,
    vi.fn(),
  );

describe("UK market replay", () => {
  it.each([
    [{ stocks: 50, cash: 30, cashRate: 5 }, 1.185],
    [{ stocks: 0, cash: 100, cashRate: 5 }, 1.05],
    [{ stocks: 100, cash: 0, cashRate: 5 }, 1.3],
  ] as const)("blends %j before applying CPI once", (mix, growth) => {
    const { annual } = marketSample(mix, 12, [
      [1999, null, null, 100],
      [2000, 0.3, 0.1, 110],
    ]);
    expect(annual[0]?.real).toBeCloseTo(growth / 1.1 - 1, 10);
  });
  it("uses a complete prior CPI and both GBP nominal total returns", () => {
    const { annual, excluded, trials } = marketSample(mixFor(50), 13, [
      [1999, null, null, 100],
      [2000, 0.3, 0.1, 110],
      [2001, 0, null, 110],
      [2002, 0, 0, 120],
      [2004, 0.1, 0.3, 121],
      [2005, 0.1, 0.2, 122],
      [2006, 0, 0, 122],
    ]);
    expect(annual[0]?.real).toBeCloseTo(1.2 / 1.1 - 1);
    expect(annual.map((x) => x.year)).toEqual([2000, 2002, 2005, 2006]);
    expect(excluded).toEqual([1999, 2000, 2001, 2002, 2003, 2004, 2006]);
    expect(trials.map((x) => x.id)).toEqual([2005]);
  });
  it("reports all incomplete starts without wrapping the last year", () => {
    const { annual, trials, excluded } = marketSample(mixFor(60), 360);
    expect(marketThrough).toBeGreaterThanOrEqual(2025);
    expect(annual).toHaveLength(marketThrough - 1870);
    expect(annual[0]?.year).toBe(1871);
    expect(annual.at(-1)?.year).toBe(marketThrough);
    expect(trials).toHaveLength(annual.length - 29);
    expect(excluded).toHaveLength(30);
    expect(trials.at(-1)?.id).toBe(marketThrough - 29);
  });
  it("links annual CPI across the 2020 boundary without a base change", () => {
    expect(ukMarketHistory.find(([year]) => year === 2020)).toEqual([
      2020, -0.0944, 0.0575243, 194.84798291,
    ]);
    const equity = marketSample(mixFor(100), 12).annual.find(
      ({ year }) => year === 2021,
    );
    expect(equity?.real).toBeCloseTo((1.16564984 * 108.7) / 111.6 - 1, 7);
    const gilt = marketSample(mixFor(0), 12).annual.find(
      ({ year }) => year === 2022,
    );
    expect(gilt?.real).toBeCloseTo(((1 - 0.19858125) * 111.6) / 121.7 - 1, 7);
  });
  it.each([24, 19])(
    "reverses the exact %i months while keeping annual growth unchanged without withdrawals",
    (months) => {
      const { fixed, alternative } = trialPaths(
        { ...plan, annualSpending: 0 },
        { ...horizon, months },
        trial,
        { kind: "replay" },
      );
      expect(fixed[12]?.accessible).toBe(10000);
      expect(fixed[24]?.accessible).toBeCloseTo(5000);
      expect(fixed.at(-1)?.accessible).toBeCloseTo(
        alternative.at(-1)?.accessible ?? -1,
      );
    },
  );
  it("exposes sequence risk when withdrawals begin", () => {
    const { fixed, alternative } = trialPaths(plan, horizon, trial, {
      kind: "replay",
    });
    expect(fixed.slice(0, 13)).toEqual(alternative.slice(0, 13));
    expect(fixed.at(-1)?.accessible).toBeLessThan(
      alternative.at(-1)?.accessible ?? 0,
    );
  });
});

describe("paired retirement trials", () => {
  it("distinguishes mean gap on failed paths from the cost of cuts on all paths", () => {
    const covered = {
      first: undefined,
      months: 0,
      gap: 0,
      balances: [],
      cuts: 100,
    };
    expect(
      fundingStats([
        covered,
        { ...covered, first: "2028-02-01", gap: 700, cuts: 300 },
      ]),
    ).toEqual({
      funded: 1,
      averageGap: 700,
      averageCuts: 200,
    });
  });
  it("keeps earlier shocks and planned changes to spending in both paths", () => {
    const { fixed, alternative } = trialPaths(
      {
        ...plan,
        monthlyRealReturns: [0.01],
        monthlySpendingFactors: Array(36).fill(0.5),
      },
      horizon,
      trial,
      simulation,
    );
    expect(fixed[1]?.accessible).toBeCloseTo(10050);
    expect(fixed.slice(0, 25)).toEqual(alternative.slice(0, 25));
    expect(alternative[25]?.spending).toBe(40);
  });
  it("applies cuts the year after a loss and leaves dated costs intact", () => {
    const { fixed, alternative } = trialPaths(
      { ...plan, flows: [{ date: "2029-01-12", label: "Bill", amount: -50 }] },
      horizon,
      trial,
      simulation,
    );
    expect(alternative.slice(0, 25)).toEqual(fixed.slice(0, 25));
    expect(alternative[25]?.spending).toBe(80);
    expect(alternative[25]?.withdrawals.isa).toBeCloseTo(130);
  });
  it("reproduces the same complete paths and ordered bands from a seed", async () => {
    const result = await run(simulation);
    expect(result.pairs).toEqual((await run(simulation)).pairs);
    expect(result.pairs).not.toEqual(
      (await run({ ...simulation, seed: 8 })).pairs,
    );
    for (const pair of result.pairs) {
      const verified = inspectTrial(result, pair.trial);
      for (const key of ["fixed", "alternative"] as const) {
        const outcome = pair[key];
        expect(outcome).not.toHaveProperty("balances");
        expect(outcome.first).toBe(verified[key].first);
        expect(outcome.gap).toBeCloseTo(verified[key].gap, 6);
        expect(outcome.remaining).toBeCloseTo(
          verified[key].balances.at(-1) ?? 0,
          6,
        );
      }
    }
    const last = result.distribution.fixed.at(-1);
    expect(last?.low).toBeLessThan(last?.middle ?? 0);
    expect(last?.high).toBeGreaterThan(last?.middle ?? 0);
  });
  it("matches a deterministic projection without sampled returns and counts bridge gaps even if assets recover", async () => {
    const base = {
      ...plan,
      accounts: plan.accounts.map((account) => ({
        ...account,
        balance: 0,
        annualRealReturn: 0.04,
      })),
      flows: [{ date: "2027-04-01", amount: 6000, label: "Maturing deposit" }],
    };
    const study = await run({ ...simulation, usePlanReturns: true }, base);
    const point = study.pairs[0];
    expect(point?.fixed).toMatchObject({
      first: "2027-01-01",
      months: 3,
      gap: 300,
      cuts: 0,
    });
    expect(point?.fixed).toEqual(point?.alternative);
    expect(point && inspectTrial(study, point.trial).fixed.balances).toEqual(
      projectHousehold(base).map((m) => m.accessible),
    );
  });
  it("cancels before evaluating a trial", async () => {
    const token = new AbortController();
    token.abort();
    await expect(
      runRiskStudy(plan, mixFor(60), simulation, token.signal, vi.fn()),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
  it("stops an in-progress study at a yield boundary", async () => {
    const token = new AbortController();
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => {
      now += 12;
      return now;
    });
    const progress = vi.fn(() => token.abort());
    try {
      await expect(
        runRiskStudy(plan, mixFor(60), simulation, token.signal, progress),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(progress).toHaveBeenCalledExactlyOnceWith(1, 20);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("risk studies on planner statements", () => {
  it.each([true, false])(
    "preserves month ends and matches plan-only balances with opening snapshot %s",
    async (openingSnapshot) => {
      const input = stopInput();
      input.facts.openingSnapshot = openingSnapshot;
      input.assumption.annualInflation = 0.03;
      input.assumption.annualFeeRate = 0.01;
      input.assumption.annualReturn = 0.07;
      const scenario = retirementStopScenarios(input).retired;
      const base = retirementRiskPlan(scenario, input.assumption, "2027-03-15");
      const result = await run({ ...simulation, usePlanReturns: true }, base);
      expect(result.dates).toEqual([
        "2027-01-31",
        "2027-02-28",
        "2027-03-31",
        "2027-04-30",
      ]);
      expect(result.horizon).toEqual({
        firstIndex: 2,
        offset: openingSnapshot ? 1 : 2,
        months: 2,
      });
      const paths = inspectTrial(result, trial).paths;
      expect(paths.fixed.map((row) => row.balances)).toEqual(
        projectRetirementCapital(scenario).points.map(
          (row) => row.statement.balances,
        ),
      );
      expect(paths.alternative).toEqual(paths.fixed);
    },
  );
  it("rebases only investments to plan inflation and fees after the stop", () => {
    const input = stopInput();
    input.facts.annualSpending = 0;
    input.assumption.annualInflation = 0.04;
    input.assumption.annualFeeRate = 0.01;
    const account = input.facts.accounts[0];
    if (!account) throw new Error("missing fixture");
    input.facts.accounts.push({ ...account, id: "fund", assetType: "stocks" });
    const base = retirementRiskPlan(
      retirementStopScenarios(input).retired,
      input.assumption,
      "2027-03-01",
    );
    const { fixed } = trialPaths(
      { ...base, preserveCashReturns: true },
      { offset: 1, months: 2 },
      trial,
      simulation,
    );
    expect(fixed[1]?.balances.fund).toBeCloseTo(100 * 0.99 ** (1 / 12), 6);
    expect(fixed[2]?.balances.cash).toBeCloseTo(100 * 0.99 ** (2 / 12), 6);
    expect(fixed[2]?.balances.fund).toBeCloseTo(
      100 * 0.99 ** (1 / 12) * (0.5 * 1.04 - 0.01) ** (1 / 12),
      6,
    );
  });
  it.each([
    { trials: 9 },
    { trials: 1001 },
    { cut: NaN },
    { seed: -1 },
    { seed: 1.5 },
  ])("rejects invalid settings %j", async (patch) => {
    await expect(run({ ...simulation, ...patch })).rejects.toThrow(/Choose/);
  });
  it("rejects an empty retirement horizon or missing market path", async () => {
    await expect(
      run(simulation, { ...plan, retirementDate: "2030-01-01" }),
    ).rejects.toThrow(/end date/);
    expect(() =>
      trialInputs(plan, { offset: 0, months: 25 }, trial, 0),
    ).toThrow(/Missing/);
    const sample = marketSample(mixFor(50), 12, []);
    expect(() => bootstrap(sample, simulation, 0)).toThrow(/block length/);
    expect(() => bootstrap(sample, simulation)).toThrow(/No complete/);
  });
});
