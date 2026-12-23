import type { Progress } from "./comparisonProgress";
import { type StopRequest, stopDates } from "./retirementMilestones";

export type Comparison = "stop";
export type Input = StopRequest;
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
