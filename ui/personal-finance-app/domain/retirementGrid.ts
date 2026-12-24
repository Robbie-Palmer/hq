import { addYears, format, parseISO } from "date-fns";
import { householdFundingTest, monthlySpending } from "finance-portfolio";
import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import { retirementStatementPlan } from "./retirementCapital";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "./retirementProjectionRange";
import {
  bootstrap,
  marketSample,
  retirementRiskPlan,
  riskHorizon,
  trialInputs,
  validateSimulation,
} from "./retirementRisk";

type GridSettings = {
  trials: number;
  seed: number;
  mix: RiskMix;
  annual: number;
  interval: number;
};
export type GridRequest = {
  input: RetirementStopSearchInput;
  settings: GridSettings;
};
export type Grid = Awaited<ReturnType<typeof retirementGrid>>;

function gridDates(
  { facts, endDate }: RetirementStopSearchInput,
  interval: number,
) {
  if (!Number.isInteger(interval) || interval < 1 || interval > 10)
    throw new Error("Choose a spacing of 1 to 10 years.");
  const centre = parseISO(facts.plannedRetirementDate);
  const at = (step: number) =>
    format(addYears(centre, step * interval), "yyyy-MM-dd");
  const first = [-2, -1, 0].find((step) => at(step) >= facts.startDate) ?? 0;
  return Array.from({ length: 5 }, (_, i) => at(first + i)).filter(
    (date) => date <= endDate,
  );
}

function prepareGrid({ input, settings }: GridRequest) {
  const { annual, interval, mix, seed, trials } = settings;
  if (!Number.isFinite(annual) || annual <= 0 || annual > 10_000_000)
    throw new Error("Choose a positive annual budget up to £10 million.");
  const simulation = {
    kind: "simulation",
    seed,
    trials,
    cut: 0,
    usePlanReturns: false,
  } as const;
  validateSimulation(simulation);
  const dates = gridDates(input, interval);
  const scenarios = retirementStopScenarios(input);
  const working = retirementStatementPlan(scenarios.working).periods;
  const retired = retirementRiskPlan(
    scenarios.retired,
    input.assumption,
    input.facts.plannedRetirementDate,
  );
  const last = working.at(-1)?.date ?? input.facts.startDate;
  const candidates = dates
    .filter((date) => date <= last)
    .map((retirementDate) => {
      const plan = {
        ...retired,
        retirementDate,
        preserveCashReturns: true,
        periods: working.map((period, i) =>
          period.date < retirementDate
            ? period
            : (retired.periods[i] ?? period),
        ),
      };
      return { plan, horizon: riskHorizon(plan).horizon };
    });
  const longest = candidates[0];
  const selectedIndex = dates.indexOf(input.facts.plannedRetirementDate);
  if (!longest || !candidates[selectedIndex])
    throw new Error("Choose an end date that includes retirement.");
  const paths = bootstrap(
    marketSample(mix, longest.horizon.months),
    simulation,
  );
  const budgets = [1.2, 1.1, 1, 0.9, 0.8].map(
    (scale) => Math.round(annual * scale * 100) / 100,
  );
  return { candidates, paths, budgets, selectedIndex };
}

// Pair the same draws from each candidate's first retirement statement.
// Rebuild income and contributions for each stop, keeping dated bills intact.
export async function retirementGrid(
  request: GridRequest,
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted();
  const { candidates, paths, budgets, selectedIndex } = prepareGrid(request);
  const next = checkpoint(signal, progress);
  const total = candidates.length * paths.length;
  const columns = [];
  for (const { plan, horizon } of candidates) {
    const tests = budgets.map((annualSpending) => {
      const budget = { ...plan, annualSpending };
      const periods = plan.periods.map((period, i) =>
        period.date < plan.retirementDate
          ? period
          : { ...period, spending: monthlySpending(budget, i) },
      );
      return householdFundingTest({ ...plan, periods }, "simulation");
    });
    const counts = budgets.map(() => 0);
    for (const [index, trial] of paths.entries()) {
      await next(columns.length * paths.length + index, total);
      const { monthlyRealReturns } = trialInputs(plan, horizon, trial, 0);
      for (const [i, funded] of tests.entries())
        if (funded({ monthlyRealReturns })) counts[i] = (counts[i] ?? 0) + 1;
    }
    columns.push({ retirementDate: plan.retirementDate, counts });
  }
  progress(total, total);
  return { columns, budgets, trials: paths.length, selectedIndex };
}
