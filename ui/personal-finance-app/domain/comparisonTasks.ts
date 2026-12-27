import { fundingOptions } from "finance-portfolio";
import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { allocationStudy } from "./allocationStudy";
import { checkpoint, type Progress } from "./comparisonProgress";
import { compareFunds, type FundTrial } from "./equityFunds";
import { retirementEstates } from "./estate";
import {
  checkRetirementMonth,
  compareTiming,
  optimiseScenario,
} from "./householdOptimiser";
import { insuranceRetirement } from "./insuranceRetirement";
import { insuranceRisk } from "./insuranceRisk";
import { jointStudy } from "./jointStudy";
import { pairedRisk } from "./pairedRisk";
import { compareQuotes, sensitivities } from "./protectionStudy";
import { type Grid, type GridRequest, retirementGrid } from "./retirementGrid";
import { type StopRequest, stopDates } from "./retirementMilestones";
import {
  type Experiment,
  type RiskPlan,
  type RiskStudy,
  runRiskStudy,
} from "./retirementRisk";
import { type Allocation, compareAllocations } from "./savingAllocation";
import { compareSavingPaths, type PathInput } from "./savingPaths";
import { rankTimelines } from "./scenarioComparison";
import { compareTimelines } from "./timelineMilestones";
import { compareWithdrawals, type DrawRequest } from "./withdrawalComparison";
import { type WorkRequest, workSpendingAnalysis } from "./workSpending";

type Requests = {
  joint: Parameters<typeof jointStudy>[0];
  month: Parameters<typeof checkRetirementMonth>[0];
  timing: Parameters<typeof compareTiming>[0];
  optimise: Parameters<typeof optimiseScenario>[0];
  allocations: Parameters<typeof allocationStudy>[0];
  timelines: Parameters<typeof compareTimelines>[0];
  pairedRisk: Parameters<typeof pairedRisk>[0];
  saving: Allocation;
  monthly: PathInput;
  withdrawals: DrawRequest;
  grid: GridRequest;
  risk: { plan: RiskPlan; mix: RiskMix; experiment: Experiment };
  stop: StopRequest;
  work: WorkRequest;
  rank: Parameters<typeof rankTimelines>[0];
  insuranceRetirement: Parameters<typeof insuranceRetirement>[0];
  insuranceRisk: Parameters<typeof insuranceRisk>[0];
  quotes: Parameters<typeof compareQuotes>[0];
  sensitivities: Parameters<typeof sensitivities>[0];
  funds: FundTrial;
  estates: Parameters<typeof retirementEstates>[0];
  fundingOptions: Parameters<typeof fundingOptions>[0];
};
type Results = {
  joint: Awaited<ReturnType<typeof jointStudy>>;
  month: Awaited<ReturnType<typeof checkRetirementMonth>>;
  timing: Awaited<ReturnType<typeof compareTiming>>;
  optimise: Awaited<ReturnType<typeof optimiseScenario>>;
  allocations: Awaited<ReturnType<typeof allocationStudy>>;
  timelines: Awaited<ReturnType<typeof compareTimelines>>;
  pairedRisk: Awaited<ReturnType<typeof pairedRisk>>;
  saving: Awaited<ReturnType<typeof compareAllocations>>;
  monthly: Awaited<ReturnType<typeof compareSavingPaths>>;
  withdrawals: ReturnType<typeof compareWithdrawals>;
  grid: Grid;
  risk: RiskStudy;
  stop: Awaited<ReturnType<typeof stopDates>>;
  work: Awaited<ReturnType<typeof workSpendingAnalysis>>;
  rank: Awaited<ReturnType<typeof rankTimelines>>;
  insuranceRetirement: Awaited<ReturnType<typeof insuranceRetirement>>;
  insuranceRisk: Awaited<ReturnType<typeof insuranceRisk>>;
  quotes: Awaited<ReturnType<typeof compareQuotes>>;
  sensitivities: Awaited<ReturnType<typeof sensitivities>>;
  funds: ReturnType<typeof compareFunds>;
  estates: ReturnType<typeof retirementEstates>;
  fundingOptions: ReturnType<typeof fundingOptions>;
};
export type Comparison = keyof Requests;
export type Input<K extends Comparison = Comparison> = Requests[K];
export type Output<K extends Comparison = Comparison> = Results[K];
export type Reply<K extends Comparison = Comparison> =
  | { kind: "ready" }
  | { kind: "progress"; done: number; total: number }
  | { kind: "result"; value: Output<K> }
  | { kind: "error"; message: string };

type ProtectionStudy =
  | "insuranceRetirement"
  | "insuranceRisk"
  | "quotes"
  | "sensitivities";
const protectionStudies = new Set<unknown>([
  "insuranceRetirement",
  "insuranceRisk",
  "quotes",
  "sensitivities",
]);
const isProtectionStudy = (key: unknown): key is ProtectionStudy =>
  protectionStudies.has(key);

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
  if (key === "saving" && "cashId" in input)
    return compareAllocations(input, checkpoint(signal, progress));
  if (key === "monthly" && "cappedLoans" in input)
    return compareSavingPaths(input, signal, progress);
  if (key === "withdrawals" && "alt" in input) return compareWithdrawals(input);
  if (key === "grid" && "input" in input && "settings" in input)
    return retirementGrid(input, signal, progress);
  if (key === "work" && "role" in input)
    return workSpendingAnalysis(input, signal, progress);
  if (key === "rank" && "candidates" in input)
    return rankTimelines(input, signal, progress);
  if (key === "stop" && "facts" in input)
    return stopDates(input, signal, progress);
  if (isProtectionStudy(key))
    return executeProtectionStudy(key, input, signal, progress);
  return executeScenarioStudy(key, input, signal, progress);
}

function executeProtectionStudy(
  key: ProtectionStudy,
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  if (key === "insuranceRetirement")
    return insuranceRetirement(
      input as Requests["insuranceRetirement"],
      signal,
      progress,
    );
  if (key === "insuranceRisk")
    return insuranceRisk(input as Requests["insuranceRisk"], signal, progress);
  if (key === "quotes")
    return compareQuotes(input as Requests["quotes"], signal, progress);
  return sensitivities(input as Requests["sensitivities"], signal, progress);
}

function executeScenarioStudy(
  key: unknown,
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  if (key === "estates" && "facts" in input) return retirementEstates(input);
  if (key === "allocations" && "source" in input)
    return allocationStudy(input, signal, progress);
  if (
    key === "timelines" &&
    "baseline" in input &&
    "scenario" in input &&
    "earliest" in input
  )
    return compareTimelines(input, signal, progress);
  if (
    key === "pairedRisk" &&
    "scenario" in input &&
    "baseline" in input &&
    "trials" in input
  )
    return pairedRisk(input, signal, progress);
  if (key === "risk" && "experiment" in input)
    return runRiskStudy(
      input.plan,
      input.mix,
      input.experiment,
      signal,
      progress,
    );
  return executeSavingStudy(key, input, signal, progress);
}
function executeSavingStudy(
  key: unknown,
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  if (key === "fundingOptions" && "today" in input)
    return fundingOptions(input as Requests["fundingOptions"]);
  if (key === "funds" && "pooledCost" in input) return compareFunds(input);
  if (key === "month" && "study" in input && "stress" in input)
    return checkRetirementMonth(input, signal, progress);
  if (key === "joint" && "people" in input && "objective" in input)
    return jointStudy(input, signal, progress);
  if (key === "timing" && "split" in input)
    return compareTiming(input, signal, progress);
  if (
    key === "optimise" &&
    "choices" in input &&
    "cashIds" in input &&
    "settings" in input
  )
    return optimiseScenario(input, signal, progress);
  throw new Error("Unknown comparison task.");
}
