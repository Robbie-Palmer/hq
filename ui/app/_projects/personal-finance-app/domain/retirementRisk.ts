import {
  forecastMonths,
  type HouseholdMonth,
  type HouseholdPlan,
  type PlanAccount,
  projectHousehold,
  simulateHousehold,
} from "finance-portfolio";
import { realRate } from "finance-portfolio/returns";
import {
  type RiskMix,
  RiskMixSchema,
} from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import {
  type RetirementCapitalScenario,
  retirementStatementPlan,
} from "./retirementCapital";
import type { RetirementAssumptionSet } from "./retirementProjectionRange";
import {
  type MarketYear,
  marketThrough,
  ukMarketHistory,
} from "./ukMarketHistory";

export type RiskPlan = HouseholdPlan & {
  marketAssumptions?: { inflation: number; fee: number };
};

export function retirementRiskPlan(
  scenario: RetirementCapitalScenario,
  { annualInflation, annualFeeRate }: RetirementAssumptionSet,
  retirementDate: string,
) {
  const plan = retirementStatementPlan(scenario);
  return {
    ...plan,
    retirementDate,
    marketAssumptions: { inflation: annualInflation, fee: annualFeeRate },
    accounts: plan.accounts.map((account, index) => {
      const asset = scenario.accounts[index]?.assetType;
      const assetClass: PlanAccount["assetClass"] =
        asset === "stocks" || asset === "bonds" || asset === "cash"
          ? asset
          : "other";
      return { ...account, assetClass };
    }),
  };
}

export const riskModel = `UK annual v3 · through ${marketThrough}`;
export type Experiment =
  | { kind: "replay" }
  | {
      kind: "simulation";
      seed: number;
      trials: number;
      cut: number;
      usePlanReturns: boolean;
    };

type Observation = { year: number; real: number };
export type Trial = { id: number; observations: Observation[] };

function pairedReturns(mix: RiskMix, history: readonly MarketYear[]) {
  RiskMixSchema.parse(mix);
  const stocks = mix.stocks / 100;
  const cash = mix.cash / 100;
  const rate = mix.cashRate / 100;
  const gilts = (100 - mix.stocks - mix.cash) / 100;
  const observations = new Map<number, Observation>();
  const prices = new Map(history.map(([year, , , cpi]) => [year, cpi]));
  for (const [year, equities, bonds, cpi] of history) {
    const prior = prices.get(year - 1);
    if (!cpi || !prior || equities == null || bonds == null) continue;
    const nominal = stocks * equities + gilts * bonds + cash * rate;
    observations.set(year, { year, real: realRate(nominal, cpi / prior - 1) });
  }
  return observations;
}

export function marketSample(
  mix: RiskMix,
  months: number,
  history: readonly MarketYear[] = ukMarketHistory,
) {
  const observations = pairedReturns(mix, history);
  const years = Math.ceil(months / 12);
  const trials: Trial[] = [];
  const excluded: number[] = [];
  const first = history[0]?.[0] ?? 0;
  const last = history.at(-1)?.[0] ?? -1;
  for (let id = first; id <= last; id++) {
    const window: Observation[] = [];
    for (let year = id; year < id + years; year++) {
      const observation = observations.get(year);
      if (!observation) break;
      window.push(observation);
    }
    if (window.length === years && years > 0)
      trials.push({ id, observations: window });
    else excluded.push(id);
  }
  return { annual: [...observations.values()], trials, excluded, years };
}

// Draw contiguous blocks without crossing missing calendar years.
export function bootstrap(
  sample: ReturnType<typeof marketSample>,
  settings: Extract<Experiment, { kind: "simulation" }>,
  blockYears = 1,
) {
  if (settings.usePlanReturns) return [{ id: 1, observations: [] }];
  let state = settings.seed >>> 0;
  if (!Number.isInteger(blockYears) || blockYears < 1)
    throw new Error("Invalid market block length.");
  const blocks = sample.annual
    .map((_, i) => sample.annual.slice(i, i + blockYears))
    .filter(
      (block) =>
        block.length === blockYears &&
        block.every((obs, i) => obs.year === Number(block[0]?.year) + i),
    );
  const draw = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const block = blocks[Math.floor((state / 2 ** 32) * blocks.length)];
    if (!block) throw new Error("No complete market blocks available.");
    return block;
  };
  // Draw across trials before moving to the next year. Changing the stop date
  // truncates each path without silently reshuffling later trials.
  const paths: Trial[] = Array.from({ length: settings.trials }, (_, i) => ({
    id: i + 1,
    observations: [],
  }));
  for (let year = 0; year < sample.years; year += blockYears)
    for (const path of paths)
      path.observations.push(...draw().slice(0, sample.years - year));
  return paths;
}

type Horizon = { offset: number; months: number };

export function trialInputs(
  plan: RiskPlan,
  { offset, months }: Horizon,
  trial: Trial,
  cut: number,
) {
  // Keep the saved rates until the first retirement month. Smooth annual
  // observations geometrically and truncate only the final partial year.
  const monthlyRealReturns = Array.from(
    { length: offset },
    (_, i) => plan.monthlyRealReturns?.[i],
  );
  const monthlySpendingFactors = Array.from(
    { length: offset },
    (_, i) => plan.monthlySpendingFactors?.[i],
  );
  const { inflation = 0, fee = 0 } = plan.marketAssumptions ?? {};
  for (let i = 0; i < months; i++) {
    const year = Math.floor(i / 12);
    const observation = trial.observations[year];
    if (!observation) throw new Error("Missing historical year.");
    // Statement plans record nominal cash flows. Rebase the historical
    // purchasing-power return to the same inflation and fee assumptions.
    const factor = (1 + observation.real) * (1 + inflation) - fee;
    monthlyRealReturns.push(Math.max(0, factor) ** (1 / 12) - 1);
    const previousReturn = trial.observations[year - 1]?.real ?? 0;
    const baseline = plan.monthlySpendingFactors?.[offset + i] ?? 1;
    monthlySpendingFactors.push(baseline * (previousReturn < 0 ? 1 - cut : 1));
  }
  return { monthlyRealReturns, monthlySpendingFactors };
}

export function trialPaths(
  plan: RiskPlan,
  horizon: Horizon,
  trial: Trial,
  experiment: Experiment,
  project = projectHousehold,
) {
  if (experiment.kind === "simulation" && experiment.usePlanReturns) {
    const fixed = project(plan);
    return { fixed, alternative: fixed };
  }
  const { monthlyRealReturns, monthlySpendingFactors } = trialInputs(
    plan,
    horizon,
    trial,
    experiment.kind === "simulation" ? experiment.cut : 0,
  );
  const fixed = project({ ...plan, monthlyRealReturns });
  // Reverse the exact months, including any final partial year.
  const alternative =
    experiment.kind === "replay"
      ? project({
          ...plan,
          monthlyRealReturns: [
            ...monthlyRealReturns.slice(0, horizon.offset),
            ...monthlyRealReturns.slice(horizon.offset).reverse(),
          ],
        })
      : project({
          ...plan,
          monthlyRealReturns,
          monthlySpendingFactors,
        });
  return { fixed, alternative };
}

function summarize(path: HouseholdMonth[], fixed: HouseholdMonth[]) {
  let gap = 0;
  let months = 0;
  let cuts = 0;
  let first: string | undefined;
  const balances = path.map((point, i) => {
    cuts += (fixed[i]?.spending ?? 0) - point.spending;
    if (point.shortfall >= 0.005) {
      first ??= point.date;
      gap += point.shortfall;
      months++;
    }
    return point.accessible + point.restrictedPension;
  });
  return { gap, months, first, cuts, balances };
}

export type PathSummary = ReturnType<typeof summarize>;
type Pair = { trial: Trial; fixed: PathSummary; alternative: PathSummary };

export function fundingStats(
  paths: Pick<PathSummary, "first" | "gap" | "cuts">[],
) {
  const gaps = paths.filter((path) => path.first);
  const cuts = paths.reduce((total, path) => total + path.cuts, 0);
  return {
    funded: paths.length - gaps.length,
    averageGap: gaps.length
      ? gaps.reduce((total, path) => total + path.gap, 0) / gaps.length
      : 0,
    averageCuts: paths.length ? cuts / paths.length : 0,
  };
}

function bands(pairs: Pair[], key: "fixed" | "alternative") {
  return (
    pairs[0]?.fixed.balances.map((_, time) => {
      const values = pairs
        .map((pair) => pair[key].balances[time] ?? 0)
        .sort((a, b) => a - b);
      const percentile = (p: number) =>
        values[Math.ceil(p * values.length) - 1];
      return {
        time,
        low: percentile(0.1),
        middle: percentile(0.5),
        high: percentile(0.9),
      };
    }) ?? []
  );
}

export function riskHorizon(plan: RiskPlan) {
  const statements =
    plan.periods?.map((period) => period.date) ?? forecastMonths(plan);
  const dates =
    statements[0] === plan.startDate
      ? statements
      : [plan.startDate, ...statements];
  const offset = statements.findIndex(
    (date) => date > plan.startDate && date >= plan.retirementDate,
  );
  if (offset < 0)
    throw new Error("Choose an end date that includes retirement.");
  const months = statements.length - offset;
  return {
    dates,
    horizon: { offset, months, firstIndex: dates.length - months },
  };
}

export function validateSimulation({
  trials,
  seed,
  cut,
}: Extract<Experiment, { kind: "simulation" }>) {
  if (!Number.isInteger(trials) || trials < 10 || trials > 1000)
    throw new Error("Choose 10 to 1000 trials.");
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295)
    throw new Error("Choose a whole seed from 0 to 4294967295.");
  if (!Number.isFinite(cut) || cut < 0 || cut > 1)
    throw new Error("Choose a spending cut from 0% to 100%.");
}

export async function runRiskStudy(
  plan: RiskPlan,
  mix: RiskMix,
  experiment: Experiment,
  signal: AbortSignal,
  progress: Progress,
) {
  plan = { ...plan, preserveCashReturns: true };
  const start = performance.now();
  signal.throwIfAborted();
  const { dates, horizon } = riskHorizon(plan);
  if (experiment.kind === "simulation" && !experiment.usePlanReturns)
    validateSimulation(experiment);
  const control = experiment.kind === "simulation" && experiment.usePlanReturns;
  const sample = control
    ? { annual: [], trials: [], excluded: [], years: 0 }
    : marketSample(mix, horizon.months);
  const trials =
    experiment.kind === "replay"
      ? sample.trials
      : bootstrap(sample, experiment);
  const pairs: Pair[] = [];
  const next = checkpoint(signal, progress);
  for (const trial of trials) {
    signal.throwIfAborted();
    const { fixed, alternative } = trialPaths(
      plan,
      horizon,
      trial,
      experiment,
      control ? projectHousehold : simulateHousehold,
    );
    pairs.push({
      trial,
      fixed: summarize(fixed, fixed),
      alternative: summarize(alternative, fixed),
    });
    await next(pairs.length, trials.length);
  }
  signal.throwIfAborted();
  if (pairs.length) progress(pairs.length, trials.length);
  pairs.sort(
    (a, b) =>
      b.fixed.gap - a.fixed.gap ||
      (a.fixed.balances.at(-1) ?? 0) - (b.fixed.balances.at(-1) ?? 0),
  );
  return {
    plan,
    experiment,
    // Keep the trial seeds and outcomes. Transferring every monthly balance
    // would copy two large matrices just to display one selected path.
    pairs: pairs.map(({ trial, fixed, alternative }) => ({
      trial,
      fixed: outcome(fixed),
      alternative: outcome(alternative),
    })),
    distribution: {
      fixed: bands(pairs, "fixed"),
      alternative: bands(pairs, "alternative"),
    },
    dates,
    horizon,
    sample: { annual: sample.annual, excluded: sample.excluded },
    elapsed: performance.now() - start,
  };
}

export type RiskStudy = Awaited<ReturnType<typeof runRiskStudy>>;

function outcome({ balances, ...summary }: PathSummary) {
  return { ...summary, remaining: balances.at(-1) ?? 0 };
}

export function inspectTrial(study: RiskStudy, trial: Trial) {
  const paths = trialPaths(study.plan, study.horizon, trial, study.experiment);
  return {
    trial,
    paths,
    fixed: summarize(paths.fixed, paths.fixed),
    alternative: summarize(paths.alternative, paths.fixed),
  };
}
