import { addDays, format, parseISO } from "date-fns";
import {
  householdFundingTest,
  monthlySpending,
  projectHousehold,
  type StatementPeriod,
} from "finance-portfolio";
import { checkpoint, type Progress } from "./comparisonProgress";
import { retirementStatementPlan } from "./retirementCapital";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "./retirementProjectionRange";

type Plan = ReturnType<typeof retirementStatementPlan>;
type Budgets = { lean: number; fat: number };
export type StopRequest = RetirementStopSearchInput & { budgets?: Budgets };
export type MilestoneDates = {
  lean: string | null;
  full: string | null;
  fat: string | null;
  mortgageFree: string | null;
  hasMortgage: boolean;
};

function dayAfter(date: string) {
  return format(addDays(parseISO(date), 1), "yyyy-MM-dd");
}

// Up to the stop, every trial shares the same earnings and mortgage history.
// Use actual balances so a scheduled payment alone cannot prove payoff.
// Without a worker, cancellation must wait for this one synchronous projection.
function mortgagePayoff(plan: Plan) {
  const loans = new Set(
    plan.accounts.filter((a) => a.isMortgage && a.balance < 0).map((a) => a.id),
  );
  if (!loans.size) return undefined;
  const cleared = projectHousehold(plan).find((row) =>
    [...loans].every((id) => (row.balances[id] ?? -Infinity) >= 0),
  );
  if (!cleared) return null;
  const dates = cleared.ledger.movements
    .filter((m) => m.kind === "instalment")
    .map((m) => m.date);
  for (const sale of cleared.releases ?? []) {
    if (
      sale.liabilitySettlements.some(
        (s) => loans.has(s.accountId) && s.amount > 0,
      )
    )
      dates.push(sale.date);
  }
  const latest = dates.toSorted((a, b) => a.localeCompare(b)).at(-1);
  return dayAfter(latest ?? cleared.date);
}

function withBudget(plan: Plan, annualSpending: number): StatementPeriod[] {
  const trial = { ...plan, annualSpending };
  // Growth runs from the valuation, even when the new budget starts years later.
  return plan.periods.map((period, index) => ({
    ...period,
    spending: monthlySpending(trial, index),
  }));
}

function validateBudgets(plan: Plan, { lean, fat }: Budgets) {
  if (
    !Number.isFinite(lean) ||
    !Number.isFinite(fat) ||
    lean < 0 ||
    lean > plan.annualSpending ||
    fat < plan.annualSpending
  )
    throw new Error(
      "Choose annual budgets below and above planned living costs.",
    );
}

function stopSearch(input: StopRequest, next: ReturnType<typeof checkpoint>) {
  const scenarios = retirementStopScenarios(input);
  const retired = retirementStatementPlan(scenarios.retired);
  const working = retirementStatementPlan(scenarios.working);
  const payChanges =
    input.facts.annualNetEmploymentIncome > 0 ||
    Boolean(scenarios.working.contributions?.length);
  const budgets = new Set([retired.annualSpending]);
  if (input.budgets) {
    validateBudgets(retired, input.budgets);
    budgets.add(input.budgets.lean);
    budgets.add(input.budgets.fat);
  }
  const payoff = input.budgets && mortgagePayoff(working);
  const total =
    working.periods.length * (budgets.size + Number(Boolean(payoff)));
  return { working, retired, next, payoff, total, payChanges, offset: 0 };
}

async function firstStop(
  search: ReturnType<typeof stopSearch>,
  annual = search.retired.annualSpending,
  from = search.retired.startDate,
) {
  const { retired, working, next, total, payChanges } = search;
  const sameBudget = annual === retired.annualSpending;
  const periods = sameBudget
    ? [...retired.periods]
    : withBudget(retired, annual);
  const start = search.offset;
  search.offset += periods.length;
  let date = from;
  // Each statement strictly before the stop receives pay and contributions
  // and uses the original budget. Keep at least one retired statement.
  for (const [index, period] of working.periods.entries()) {
    await next(start + index, total);
    if (period.date >= from) {
      if (householdFundingTest({ ...retired, periods })({})) return date;
      if (sameBudget && !payChanges) break;
      date = dayAfter(period.date);
    }
    periods[index] = period;
  }
  return null;
}

export async function stopDates(
  input: StopRequest,
  signal: AbortSignal,
  progress: Progress,
): Promise<{ date: string | null; milestones?: MilestoneDates }> {
  const search = stopSearch(input, checkpoint(signal, progress));
  const { payoff, retired } = search;
  if (!input.budgets) return { date: await firstStop(search) };
  const full = await firstStop(search);
  // Reserve a payoff search until the full-budget result rules it out.
  const checkPayoff = payoff && full && full < payoff;
  if (payoff && !checkPayoff) search.total -= retired.periods.length;
  const atBudget = (amount: number) =>
    amount === retired.annualSpending ? full : firstStop(search, amount);
  const lean = await atBudget(input.budgets.lean);
  const fat = await atBudget(input.budgets.fat);
  let mortgageFree = payoff ? full : null;
  if (checkPayoff)
    mortgageFree = await firstStop(search, retired.annualSpending, payoff);
  if (search.total > 0) progress(search.total, search.total);
  return {
    date: full,
    milestones: {
      full,
      lean,
      fat,
      mortgageFree,
      hasMortgage: payoff !== undefined,
    },
  };
}
