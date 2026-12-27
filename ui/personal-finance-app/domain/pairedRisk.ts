import {
  forecastMonths,
  type HouseholdPlan,
  householdFundingTest,
} from "finance-portfolio";
import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import {
  bootstrap,
  marketSample,
  type RiskPlan,
  trialInputs,
} from "./retirementRisk";
import { statementPayroll } from "./scenarioComparison";

type Inputs = {
  scenario: RiskPlan;
  baseline: RiskPlan;
  mix: RiskMix;
  trials: number;
};
export function commonMarketPaths(
  scenario: RiskPlan,
  mix: RiskMix,
  trials: number,
  seed = 362047,
  blockYears = 1,
) {
  const dates =
    scenario.periods?.map((p) => p.date) ?? forecastMonths(scenario);
  const offset = dates[0] === scenario.startDate ? 1 : 0;
  const months = dates.length - offset;
  const sample = marketSample(mix, months);
  const paths = bootstrap(
    sample,
    {
      kind: "simulation",
      trials,
      seed,
      cut: 0,
      usePlanReturns: false,
    },
    blockYears,
  );
  return {
    years: sample.annual.length,
    paths: paths.map(
      (path) =>
        trialInputs(scenario, { offset, months }, path, 0).monthlyRealReturns,
    ),
  };
}

function validatePair(scenario: RiskPlan, baseline: RiskPlan, trials: number) {
  if (
    scenario.startDate !== baseline.startDate ||
    scenario.endDate !== baseline.endDate ||
    scenario.periods?.length !== baseline.periods?.length ||
    scenario.periods?.some((p, i) => p.date !== baseline.periods?.[i]?.date)
  )
    throw new Error("Use matching forecast dates.");
  if (
    (baseline.marketAssumptions?.inflation ?? 0) !==
      (scenario.marketAssumptions?.inflation ?? 0) ||
    (baseline.marketAssumptions?.fee ?? 0) !==
      (scenario.marketAssumptions?.fee ?? 0)
  )
    throw new Error("Use matching inflation and fee assumptions.");
  if (!Number.isInteger(trials) || trials < 1 || trials > 5000)
    throw new Error("Check the market mix and simulation count.");
}

export async function pairedRisk(
  { scenario, baseline, mix, trials }: Inputs,
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted();
  validatePair(scenario, baseline, trials);
  const { years, paths } = commonMarketPaths(scenario, mix, trials);
  const test = (p: HouseholdPlan) =>
    householdFundingTest(
      { ...statementPayroll(p), preserveCashReturns: true },
      "simulation",
    );
  const a = test(baseline),
    b = test(scenario);
  let both = 0,
    onlyBase = 0,
    onlyScenario = 0;
  const tick = checkpoint(signal, progress);
  for (const [i, path] of paths.entries()) {
    await tick(i, trials);
    const monthlyRealReturns = path;
    const left = a({ monthlyRealReturns }),
      right = b({ monthlyRealReturns });
    if (left && right) both++;
    else if (left) onlyBase++;
    else if (right) onlyScenario++;
  }
  return {
    both,
    onlyBase,
    onlyScenario,
    neither: trials - both - onlyBase - onlyScenario,
    trials,
    years,
  };
}
