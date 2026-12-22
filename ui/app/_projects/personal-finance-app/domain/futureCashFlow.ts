import {
  type ActualCashFlow,
  type CashFlowDecision,
  type Commitment,
  CommitmentSchema,
  type CommitmentStage,
  type DecisionStage,
  type FutureCashFlow,
} from "personal-finance-contracts/future-cash-flow";
import { DEFAULT_BASE_CURRENCY } from "./currency";
import type { PlannedExpenditure } from "./plannedExpenditure";

export * from "personal-finance-contracts/future-cash-flow";

export {
  type PlanningCase,
  PlanningCaseSchema,
} from "planning-case-domain";

type ForecastCashFlowBase = {
  id: string;
  futureCashFlowId: string;
  stageId: string;
  name: string;
  date: string;
  amount: number;
  currency: FutureCashFlow["currency"];
  kind: FutureCashFlow["kind"];
  planningCaseId?: string;
};

export type ForecastCashFlow = ForecastCashFlowBase &
  (
    | { direction: "payment"; fromAccountId: string }
    | { direction: "receipt"; toAccountId: string }
  );

export type DecisionForecastSelection = {
  decisionIds: readonly string[];
  amount: "minimum" | "expected" | "maximum";
  timing: "earliest" | "expected" | "latest";
};

export function settledCashFlowAmount(
  actuals: readonly ActualCashFlow[],
): number {
  return actuals.reduce(
    (total, actual) =>
      total +
      (actual.direction === "payment" || actual.direction === "receipt"
        ? actual.amount
        : -actual.amount),
    0,
  );
}

function selectedDecisionAmount(
  stage: DecisionStage,
  selection: DecisionForecastSelection | undefined,
): number {
  if (selection?.amount === "minimum") {
    return stage.direction === "receipt"
      ? stage.maximumAmount
      : stage.minimumAmount;
  }
  if (selection?.amount === "maximum") {
    return stage.direction === "receipt"
      ? stage.minimumAmount
      : stage.maximumAmount;
  }
  return stage.expectedAmount;
}

function selectedDecisionDate(
  stage: DecisionStage,
  selection: DecisionForecastSelection | undefined,
): string {
  if (selection?.timing === "earliest") {
    return stage.direction === "receipt"
      ? (stage.latestDate ?? stage.expectedDate)
      : (stage.earliestDate ?? stage.expectedDate);
  }
  if (selection?.timing === "latest") {
    return stage.direction === "receipt"
      ? (stage.earliestDate ?? stage.expectedDate)
      : (stage.latestDate ?? stage.expectedDate);
  }
  return stage.expectedDate;
}

function decisionForecastItems(
  record: CashFlowDecision,
  selection: DecisionForecastSelection | undefined,
): ForecastCashFlow[] {
  return record.stages.flatMap((stage) => {
    const remaining = Math.max(
      selectedDecisionAmount(stage, selection) -
        settledCashFlowAmount(stage.actuals),
      0,
    );
    return remaining === 0
      ? []
      : [
          forecastItem(
            record,
            stage,
            selectedDecisionDate(stage, selection),
            remaining,
          ),
        ];
  });
}

/** Job-specific costs and receipts only apply when trying that job. */
export function baselineCashFlows(
  records: readonly FutureCashFlow[],
  jobs: readonly { includedFutureCashFlowIds?: readonly string[] }[],
) {
  const linked = new Set(
    jobs.flatMap((job) => job.includedFutureCashFlowIds ?? []),
  );
  return records.filter((record) => !linked.has(record.id));
}

export function futureCashFlowForecastItems(
  records: readonly FutureCashFlow[],
  selection?: DecisionForecastSelection,
): ForecastCashFlow[] {
  const selectedDecisionIds =
    selection == null ? null : new Set(selection.decisionIds);
  return records
    .flatMap((record): ForecastCashFlow[] => {
      if (record.kind === "commitment") {
        if (record.status !== "active") return [];
        return record.stages.flatMap((stage) => {
          const remaining = Math.max(
            stage.amount - settledCashFlowAmount(stage.actuals),
            0,
          );
          return remaining === 0
            ? []
            : [forecastItem(record, stage, stage.dueDate, remaining)];
        });
      }
      const included =
        selectedDecisionIds == null
          ? record.status === "selected"
          : selectedDecisionIds.has(record.id);
      if (!included) return [];
      return decisionForecastItems(record, selection);
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

function forecastItem(
  record: FutureCashFlow,
  stage: CommitmentStage | DecisionStage,
  date: string,
  amount: number,
): ForecastCashFlow {
  const base = {
    id: `${record.id}:${stage.id}`,
    futureCashFlowId: record.id,
    stageId: stage.id,
    name: stage.name == null ? record.name : `${record.name}: ${stage.name}`,
    date,
    amount,
    currency: record.currency,
    kind: record.kind,
    ...(record.planningCaseId == null
      ? {}
      : { planningCaseId: record.planningCaseId }),
  };
  return stage.direction === "payment"
    ? { ...base, direction: "payment", fromAccountId: stage.fromAccountId }
    : { ...base, direction: "receipt", toAccountId: stage.toAccountId };
}

export function futureCashFlowStageAccountId(
  stage: CommitmentStage | DecisionStage,
): string {
  return stage.direction === "payment"
    ? stage.fromAccountId
    : stage.toAccountId;
}

export function forecastCashFlowAccountId(flow: ForecastCashFlow): string {
  return flow.direction === "payment" ? flow.fromAccountId : flow.toAccountId;
}

export function legacyPlannedExpenditureToCommitment(
  expenditure: PlannedExpenditure,
  currency: FutureCashFlow["currency"] = DEFAULT_BASE_CURRENCY,
): Commitment {
  return CommitmentSchema.parse({
    id: expenditure.id,
    name: expenditure.name,
    labels: [],
    currency,
    kind: "commitment",
    status: "active",
    changeability: "variable",
    refundable: false,
    stages: [
      {
        id: "payment-1",
        direction: "payment",
        fromAccountId: expenditure.fromAccountId,
        dueDate: expenditure.date,
        amount: expenditure.amount,
        actuals: [],
      },
    ],
  });
}

export function futureCashFlowAccountIds(record: FutureCashFlow): string[] {
  return Array.from(new Set(record.stages.map(futureCashFlowStageAccountId)));
}
