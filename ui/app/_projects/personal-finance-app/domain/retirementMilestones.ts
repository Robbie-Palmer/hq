import { addDays, addMonths, format, parseISO } from "date-fns";
import { sumAmounts } from "finance-money";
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
type Budgets = { lean: number; fat: number; barista?: number };
export type StopRequest = RetirementStopSearchInput & { budgets?: Budgets };
export type MilestoneDates = {
  lean: string | null;
  full: string | null;
  fat: string | null;
  mortgageFree: string | null;
  hasMortgage: boolean;
  switches?: { coast: string | null; barista: string | null };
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

export function hasSwitchWindow({ facts, endDate }: RetirementStopSearchInput) {
  const { startDate, openingSnapshot, plannedRetirementDate } = facts;
  const first = openingSnapshot
    ? format(addMonths(parseISO(startDate), 1), "yyyy-MM-dd")
    : startDate;
  return first < plannedRetirementDate && plannedRetirementDate <= endDate;
}

function switchTrials(input: StopRequest, retired: Plan) {
  const pay = input.budgets?.barista;
  if (pay == null || !hasSwitchWindow(input)) return;
  if (!Number.isFinite(pay) || pay < 0)
    throw new Error("Enter a non-negative annual take-home pay.");
  const until = input.facts.plannedRetirementDate;
  const count = retired.periods.filter((period) => period.date < until).length;

  // Reuse the forecast's pay rises and other income. Neither replacement
  // job makes employee or employer pension contributions.
  const reduced = retirementStopScenarios({
    ...input,
    facts: {
      ...input.facts,
      annualNetEmploymentIncome: pay,
      contributionPlans: [],
    },
  });
  const partTime = retirementStatementPlan(reduced.working);
  const barista = [
    ...partTime.periods.slice(0, count),
    ...retired.periods.slice(count),
  ];
  // The first retired statement can include an earlier mortgage payment.
  // Match instalments when due, even if the last payday has already passed.
  const coast = retired.periods.map((period, index) => ({
    ...period,
    coverInstalmentsUntil: until,
    netIncome:
      index < count
        ? sumAmounts(period.netIncome, monthlySpending(retired, index))
        : period.netIncome,
  }));
  return { count, coast, barista };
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
  const switches = switchTrials(input, retired);
  const total =
    working.periods.length * (budgets.size + Number(Boolean(payoff))) +
    2 * (switches?.count ?? 0);
  return {
    working,
    retired,
    switches,
    next,
    payoff,
    total,
    payChanges,
    offset: 0,
  };
}

type Search = ReturnType<typeof stopSearch>;

async function firstChange(
  search: Search,
  periods: StatementPeriod[],
  count: number,
  from = search.retired.startDate,
  identical = false,
) {
  const { retired, working, next, total } = search;
  const start = search.offset;
  search.offset += count;
  let date = from;
  // Pay and pension contributions continue on statements strictly before
  // the change. Each trial must include at least one changed statement.
  for (const [index, period] of working.periods.entries()) {
    if (index >= count) break;
    await next(start + index, total);
    if (period.date >= from) {
      if (householdFundingTest({ ...retired, periods })({})) return date;
      if (identical) break;
      date = dayAfter(period.date);
    }
    periods[index] = period;
  }
  return null;
}

function firstStop(
  search: Search,
  annual = search.retired.annualSpending,
  from = search.retired.startDate,
) {
  const { retired, payChanges } = search;
  const sameBudget = annual === retired.annualSpending;
  const periods = sameBudget
    ? [...retired.periods]
    : withBudget(retired, annual);
  return firstChange(
    search,
    periods,
    periods.length,
    from,
    sameBudget && !payChanges,
  );
}

async function switchDates(search: Search) {
  const trials = search.switches;
  if (!trials) return;
  return {
    coast: await firstChange(search, trials.coast, trials.count),
    barista: await firstChange(search, trials.barista, trials.count),
  };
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
  const switches = await switchDates(search);
  if (search.total > 0) progress(search.total, search.total);
  return {
    date: full,
    milestones: {
      full,
      lean,
      fat,
      mortgageFree,
      hasMortgage: payoff !== undefined,
      ...(switches && { switches }),
    },
  };
}
