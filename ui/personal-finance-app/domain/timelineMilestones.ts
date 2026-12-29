import { sumAmounts } from "finance-money";
import {
  extendFinalRoles,
  type HouseholdPlan,
  householdFundingTest,
  monthlySpending,
  projectHousehold,
  type StatementPeriod,
} from "finance-portfolio";
import { checkpoint, type Progress } from "./comparisonProgress";
import { statementPayroll } from "./scenarioComparison";

type Timelines = {
  baseline: HouseholdPlan;
  scenario: HouseholdPlan;
  earliest: string;
};
const month = (date: string) => date.slice(0, 7);

function statements(plan: HouseholdPlan) {
  const { periods } = statementPayroll(plan, !!plan.savingPolicy);
  if (!periods?.length)
    throw new Error("Choose a forecast with dated statements.");
  return periods;
}

// Keep dated receipts, bills and breaks. Move the switch one statement at
// a time because an early gap can make a later stop unaffordable too.
async function firstFunded(
  plan: HouseholdPlan,
  earnings: StatementPeriod[],
  periods: StatementPeriod[],
  earliest: string,
  tick: ReturnType<typeof checkpoint>,
  coast: boolean,
) {
  const jobs = plan.savingPolicy ? extendFinalRoles(plan).work : [];
  for (const [i, period] of earnings.entries()) {
    if (coast && month(period.date) >= month(plan.retirementDate)) break;
    await tick(i, periods.length);
    if (period.date >= earliest) {
      const retirementDate = coast ? plan.retirementDate : period.date;
      if (
        householdFundingTest({
          ...plan,
          periods,
          retirementDate,
          flows: [],
          work: jobs.map((job) =>
            job.endDate && job.endDate < period.date
              ? job
              : { ...job, endDate: period.date },
          ),
        })({})
      )
        return period.date;
    }
    periods[i] = period;
  }
  return null;
}

function employmentPeriods(plan: HouseholdPlan) {
  return statements({
    ...extendFinalRoles(plan),
    retirementDate: plan.endDate,
  });
}

export function fullRetirement(
  plan: HouseholdPlan,
  earliest: string,
  tick: ReturnType<typeof checkpoint>,
) {
  return firstFunded(
    plan,
    employmentPeriods(plan),
    statements({ ...plan, work: [] }),
    earliest,
    tick,
    false,
  );
}

async function milestones(
  plan: HouseholdPlan,
  earliest: string,
  tick: ReturnType<typeof checkpoint>,
) {
  const retired = statements({ ...plan, work: [] });
  const working = employmentPeriods(plan);
  const coast = retired.map((period, i) => ({
    ...period,
    coverInstalmentsUntil: plan.retirementDate,
    netIncome:
      month(period.date) < month(plan.retirementDate)
        ? sumAmounts(
            period.netIncome ?? 0,
            period.spending ?? monthlySpending(plan, i),
          )
        : period.netIncome,
  }));
  const full = await firstFunded(plan, working, retired, earliest, tick, false);
  const switchDate = await firstFunded(
    plan,
    working,
    coast,
    earliest,
    (i, n) => tick(n + i, n),
    true,
  );
  return {
    full,
    coast: switchDate,
    shockGap: retirementShockGap(plan, working),
  };
}

// The opening balance earns no return. A retirement outside the projected
// return periods cannot be reported as a successful stress test.
function retirementShockGap(plan: HouseholdPlan, periods: StatementPeriod[]) {
  const stop = month(plan.retirementDate);
  const applies = periods.some(
    ({ date }, i) =>
      date !== plan.startDate &&
      (month(date) === stop || (i === 0 && stop <= month(plan.startDate))),
  );
  if (!applies) return null;
  const stressed = projectHousehold({
    ...statementPayroll(plan),
    retirementShock: -0.25,
  });
  return stressed.find((row) => row.shortfall >= 0.005)?.date;
}

export async function compareTimelines(
  { baseline, scenario, earliest }: Timelines,
  signal: AbortSignal,
  progress: Progress,
) {
  const next = checkpoint(signal, progress);
  const study = (plan: HouseholdPlan, offset: number) =>
    milestones(plan, earliest, (i, n) => next(offset * n + i, 4 * n));
  const before = await study(baseline, 0);
  const after = await study(scenario, 2);
  return { before, after };
}
