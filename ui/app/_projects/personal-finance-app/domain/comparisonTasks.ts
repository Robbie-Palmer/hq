import type { Progress } from "./comparisonProgress";
import { type StopRequest, stopDates } from "./retirementMilestones";
import { type WorkRequest, workSpendingAnalysis } from "./workSpending";

type Requests = { stop: StopRequest; work: WorkRequest };
type Results = {
  stop: Awaited<ReturnType<typeof stopDates>>;
  work: Awaited<ReturnType<typeof workSpendingAnalysis>>;
};
export type Comparison = keyof Requests;
export type Input<K extends Comparison = Comparison> = Requests[K];
export type Output<K extends Comparison = Comparison> = Results[K];
export type Reply<K extends Comparison = Comparison> =
  | { kind: "ready" }
  | { kind: "progress"; done: number; total: number }
  | { kind: "result"; value: Output<K> }
  | { kind: "error"; message: string };

export function execute<K extends Comparison>(
  key: K,
  input: Input<K>,
  signal: AbortSignal,
  progress: Progress,
): Promise<Output<K>>;
export function execute(
  key: unknown,
  input: Input,
  signal: AbortSignal,
  progress: Progress,
): Promise<Output>;
export async function execute(
  key: unknown,
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted();
  if (key === "work" && "role" in input)
    return workSpendingAnalysis(input, signal, progress);
  if (key !== "stop" || !("facts" in input))
    throw new Error("Unknown comparison task.");
  return stopDates(input, signal, progress);
}
