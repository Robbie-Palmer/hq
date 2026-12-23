import { addDays, format, parseISO } from "date-fns";
import { householdFundingTest } from "finance-portfolio";
import { checkpoint, type Progress } from "./comparisonProgress";
import { retirementStatementPlan } from "./retirementCapital";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "./retirementProjectionRange";

async function stopDates(
  input: RetirementStopSearchInput,
  signal: AbortSignal,
  progress: Progress,
) {
  const next = checkpoint(signal, progress);
  const scenarios = retirementStopScenarios(input);
  const retired = retirementStatementPlan(scenarios.retired);
  const working = retirementStatementPlan(scenarios.working);
  const periods = [...retired.periods];
  let date = retired.startDate;
  // Each statement strictly before the stop receives pay and contributions.
  // Moving the stop within the gap between statements cannot affect funding.
  // Keep at least one retired statement inside the forecast.
  for (const [index, period] of working.periods.entries()) {
    await next(index, periods.length);
    if (householdFundingTest({ ...retired, periods })({})) return { date };
    if (
      !input.facts.annualNetEmploymentIncome &&
      !scenarios.working.contributions?.length
    )
      break;
    periods[index] = period;
    date = format(addDays(parseISO(period.date), 1), "yyyy-MM-dd");
  }
  return { date: null };
}

function tasks(signal: AbortSignal, progress: Progress) {
  return {
    stop: (input: RetirementStopSearchInput) =>
      stopDates(input, signal, progress),
  };
}

type Tasks = ReturnType<typeof tasks>;
export type Comparison = keyof Tasks;
export type Input<K extends Comparison> = Parameters<Tasks[K]>[0];
export type Output<K extends Comparison> = Awaited<ReturnType<Tasks[K]>>;
export type Reply<K extends Comparison> =
  | { kind: "ready" }
  | { kind: "progress"; done: number; total: number }
  | { kind: "result"; value: Output<K> }
  | { kind: "error"; message: string };

export async function execute<K extends Comparison>(
  key: K,
  input: Input<K>,
  signal: AbortSignal,
  progress: Progress,
): Promise<Output<K>> {
  signal.throwIfAborted();
  const task = tasks(signal, progress)[key] as (
    input: Input<K>,
  ) => ReturnType<Tasks[K]>;
  return await task(input);
}
