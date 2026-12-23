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

export type Comparison = "stop";
export type Input = RetirementStopSearchInput;
export type Output = Awaited<ReturnType<typeof stopDates>>;
export type Reply =
  | { kind: "ready" }
  | { kind: "progress"; done: number; total: number }
  | { kind: "result"; value: Output }
  | { kind: "error"; message: string };

export async function execute(
  key: unknown,
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted();
  if (key !== "stop") throw new Error("Unknown comparison task.");
  return stopDates(input, signal, progress);
}
