import { addDays, format, parseISO } from "date-fns";
import { sumAmounts } from "finance-money";
import {
  type HouseholdPlan,
  householdFundingTest,
  monthlySpending,
  type StatementPeriod,
} from "finance-portfolio";
import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import { retirementStatementPlan } from "./retirementCapital";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "./retirementProjectionRange";

export type SavingPlan = HouseholdPlan & {
  periods: StatementPeriod[];
  working: StatementPeriod[];
  pensionIds: string[];
  isaIds: string[];
  ownedPensionIds: string[];
};

export function savingPlan(
  input: RetirementStopSearchInput,
  personalIds?: ReadonlySet<string>,
): SavingPlan {
  const scenarios = retirementStopScenarios(input);
  const retired = retirementStatementPlan(scenarios.retired);
  const working = retirementStatementPlan(scenarios.working);
  const personal = input.facts.accounts.filter(
    (a) => !personalIds || personalIds.has(a.id),
  );
  return {
    ...retired,
    retirementDate: input.facts.plannedRetirementDate,
    working: working.periods,
    // Cash and Lifetime ISAs also use the member's allowance, even when
    // they are not eligible destinations for this trial.
    isaIds: personal
      .filter((a) => a.taxWrapper === "isa" || a.taxWrapper === "lifetime-isa")
      .map((a) => a.id),
    ownedPensionIds: personal
      .filter((a) => a.taxWrapper === "pension")
      .map((a) => a.id),
    pensionIds: (input.facts.contributionPlans ?? []).map((p) => p.accountId),
  };
}

// The same planned receipts occur in both statement sets. Count them
// once and exclude subscriptions already included in the recorded figures.
export function plannedDeposits(
  plan: Pick<SavingPlan, "periods">,
  year: string,
  recordedThrough: string,
  ids: readonly string[],
) {
  let total = 0;
  for (const period of plan.periods) {
    for (const flow of period.flows) {
      if (
        flow.accountId &&
        ids.includes(flow.accountId) &&
        flow.amount > 0 &&
        flow.date > recordedThrough &&
        ukTaxYearForDate(flow.date) === year
      )
        total = sumAmounts(total, flow.amount);
    }
  }
  return total;
}

// Market shocks and bridge totals are keyed by statement month. A stop
// after this month's statement must not change that working statement.
function firstRetiredStatement(plan: SavingPlan) {
  return (
    plan.periods.find((p) => p.date >= plan.retirementDate)?.date ??
    plan.retirementDate
  );
}

export function atTarget(plan: SavingPlan) {
  return {
    ...plan,
    retirementDate: firstRetiredStatement(plan),
    periods: plan.periods.map((p, i) =>
      p.date < plan.retirementDate ? (plan.working[i] ?? p) : p,
    ),
  };
}

// Replace one retired statement at a time. A market fall follows the
// first retired statement, while a coast job lasts until the fixed target.
export async function firstSavingDate(
  plan: SavingPlan,
  step: () => Promise<void>,
  coast = false,
  from = plan.startDate,
) {
  const periods = coast
    ? plan.periods.map((p, i) => ({
        ...p,
        coverInstalmentsUntil: plan.retirementDate,
        netIncome:
          p.date < plan.retirementDate
            ? sumAmounts(p.netIncome ?? 0, monthlySpending(plan, i))
            : p.netIncome,
      }))
    : [...plan.periods];
  const target = firstRetiredStatement(plan);
  let stop = plan.startDate;
  for (const [i, p] of plan.working.entries()) {
    if (coast && p.date >= plan.retirementDate) break;
    await step();
    const retirementDate = coast ? target : p.date;
    if (
      p.date >= from &&
      householdFundingTest({ ...plan, periods, retirementDate })({})
    )
      return stop < from ? from : stop;
    periods[i] = p;
    stop = format(addDays(parseISO(p.date), 1), "yyyy-MM-dd");
  }
  return null;
}
