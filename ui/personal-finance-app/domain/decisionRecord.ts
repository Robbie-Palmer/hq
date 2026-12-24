import { sumAmounts } from "finance-money";
import { AdoptedDecisionForecastRecordSchema as SharedForecastSchema } from "personal-finance-contracts/decision-records";
import { z } from "zod";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { CurrencySchema } from "./currency";
import type { DecisionScenarioComparison } from "./decisionScenario";
import { settledCashFlowAmount } from "./futureCashFlow";
import {
  convertAccountAmountAtDate,
  convertMoneyAtDate,
} from "./portfolioValuation";

export const DecisionLineageKindSchema = z.enum([
  "financial-fact",
  "rate",
  "tax-rule",
  "assumption",
]);
export type DecisionLineageKind = z.infer<typeof DecisionLineageKindSchema>;

export const DecisionLineageItemSchema = z.object({
  id: z.string().min(1),
  kind: DecisionLineageKindSchema,
  label: z.string().trim().min(1),
  value: z.string().trim().min(1),
  source: z.string().trim().min(1),
  validAt: z.iso.date(),
  version: z.string().trim().min(1).optional(),
});
export type DecisionLineageItem = z.infer<typeof DecisionLineageItemSchema>;

export const DecisionForecastCheckpointSchema = z.object({
  id: z.string().min(1),
  label: z.string().trim().min(1),
  dueDate: z.iso.date(),
  expectedAmount: z.number(),
  currency: CurrencySchema,
});
export type DecisionForecastCheckpoint = z.infer<
  typeof DecisionForecastCheckpointSchema
>;

const DecisionForecastSnapshotBaseSchema = z.object({
  capturedAt: z.iso.datetime({ offset: true }),
  calculationVersion: z.string().trim().min(1),
  lineage: z.array(DecisionLineageItemSchema).min(4),
  checkpoints: z.array(DecisionForecastCheckpointSchema).min(1),
});

function validateForecastLineage(
  forecast: { lineage: DecisionLineageItem[] },
  context: z.core.$RefinementCtx,
) {
  for (const kind of DecisionLineageKindSchema.options) {
    if (!forecast.lineage.some((item) => item.kind === kind)) {
      context.addIssue({
        code: "custom",
        message: `Forecast lineage must include a ${kind}`,
        path: ["lineage"],
      });
    }
  }
}

export const DecisionForecastSnapshotSchema =
  DecisionForecastSnapshotBaseSchema.superRefine(validateForecastLineage);
export type DecisionForecastSnapshot = z.infer<
  typeof DecisionForecastSnapshotSchema
>;

export const DecisionDivergenceSourceSchema = z.object({
  kind: z.enum(["changed-assumption", "changed-reality"]),
  label: z.string().trim().min(1),
  impactAmount: z.number(),
});
export type DecisionDivergenceSource = z.infer<
  typeof DecisionDivergenceSourceSchema
>;

export const DecisionObservationSchema = z.object({
  id: z.string().min(1),
  checkpointId: z.string().min(1),
  observedAt: z.iso.datetime({ offset: true }),
  actualAmount: z.number(),
  note: z.string().trim().min(1),
  divergenceSources: z.array(DecisionDivergenceSourceSchema),
});
export type DecisionObservation = z.infer<typeof DecisionObservationSchema>;

export const DecisionInterpretationSchema = z.object({
  id: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(1),
  revisedRationale: z.string().trim().min(1),
  assumptionChanges: z
    .array(
      z.object({
        label: z.string().trim().min(1),
        previousValue: z.string().trim().min(1),
        revisedValue: z.string().trim().min(1),
      }),
    )
    .min(1),
});
export type DecisionInterpretation = z.infer<
  typeof DecisionInterpretationSchema
>;

export const TrackedFinancialDecisionRecordSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("tracked"),
  question: z.string().trim().min(1),
  decisionDate: z.iso.date(),
  selectedScenario: z.object({
    id: z.string().min(1),
    label: z.string().trim().min(1),
  }),
  rationale: z.string().trim().min(1),
  action: z.string().trim().min(1),
  forecast: DecisionForecastSnapshotSchema,
  observations: z.array(DecisionObservationSchema).default([]),
  interpretations: z.array(DecisionInterpretationSchema).default([]),
});
export type TrackedFinancialDecisionRecord = z.infer<
  typeof TrackedFinancialDecisionRecordSchema
>;

const AdoptedDecisionReferenceSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  planningCaseId: z.string().min(1).optional(),
});

const AdoptedPlanningCaseReferenceSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
});

const AdoptedCommitmentReferenceSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
});

const AdoptedSourceBalanceSchema = z.object({
  accountId: z.string().min(1),
  accountName: z.string().trim().min(1),
  date: z.iso.date(),
  balance: z.number(),
  currency: CurrencySchema,
});

const AdoptedAssumptionSetReferenceSchema = z.object({
  id: z.string().min(1),
  seriesId: z.string().min(1),
  name: z.string().trim().min(1),
  version: z.number().int().positive(),
  incomeAssumptionIds: z.array(z.string().min(1)),
  expenditureAssumptionIds: z.array(z.string().min(1)),
});

const AdoptedRateReferenceSchema = z.object({
  accountId: z.string().min(1),
  accountName: z.string().trim().min(1),
  annualRate: z.number().gt(-1),
  effectiveDate: z.iso.date(),
});

export const AdoptedForecastActionSchema = z.object({
  id: z.string().min(1),
  sourceDecisionId: z.string().min(1),
  sourceStageId: z.string().min(1),
  accountId: z.string().min(1),
  date: z.iso.date(),
  cadence: z.enum(["once", "monthly"]),
  kind: z.enum(["saving", "transfer", "payment", "receipt"]),
  name: z.string().trim().min(1),
  accountName: z.string().trim().min(1),
  amount: z.number().nonnegative(),
  currency: CurrencySchema,
});
export type AdoptedForecastAction = z.infer<typeof AdoptedForecastActionSchema>;

const AdoptedBalanceCheckpointSchema = z.object({
  date: z.iso.date(),
  accounts: z.array(
    z.object({
      accountId: z.string().min(1),
      accountName: z.string().trim().min(1),
      expectedBalance: z.number(),
      currency: CurrencySchema,
    }),
  ),
});

const AdoptedDecisionReviewSchema = z.object({
  id: z.string().min(1),
  decisionId: z.string().min(1),
  requestedAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(1),
});

export const AdoptedDecisionForecastRecordSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("adopted-forecast"),
  title: z.string().trim().min(1),
  adoptedAt: z.iso.datetime({ offset: true }),
  // Keep historical browser records readable even when they exceed the
  // shared API limits. Only the new projection needs its shared validator.
  fiProjection: SharedForecastSchema.shape.fiProjection,
  calculationVersion: z.string().trim().min(1),
  selectedDecisions: z.array(AdoptedDecisionReferenceSchema).min(1),
  undecidedDecisions: z.array(AdoptedDecisionReferenceSchema),
  planningCases: z.array(AdoptedPlanningCaseReferenceSchema),
  commitments: z.array(AdoptedCommitmentReferenceSchema),
  sourceBalances: z.array(AdoptedSourceBalanceSchema).min(1),
  assumptionSets: z.array(AdoptedAssumptionSetReferenceSchema),
  reservePreference: z.object({
    emergencyFundPlanId: z.string().min(1).optional(),
    coverageMonths: z.number().nonnegative().nullable(),
  }),
  rates: z.array(AdoptedRateReferenceSchema),
  actions: z.array(AdoptedForecastActionSchema),
  balanceCheckpoints: z.array(AdoptedBalanceCheckpointSchema).min(1),
  reviews: z.array(AdoptedDecisionReviewSchema).default([]),
});
export type AdoptedDecisionForecastRecord = z.infer<
  typeof AdoptedDecisionForecastRecordSchema
>;

export const AdoptDecisionForecastInputSchema =
  AdoptedDecisionForecastRecordSchema.omit({
    id: true,
    kind: true,
    adoptedAt: true,
    reviews: true,
  });
export type AdoptDecisionForecastInput = z.input<
  typeof AdoptDecisionForecastInputSchema
>;

export const RevisitAdoptedDecisionInputSchema = z.object({
  forecastId: z.string().min(1),
  decisionId: z.string().min(1),
  reason: z.string().trim().min(1),
});
export type RevisitAdoptedDecisionInput = z.input<
  typeof RevisitAdoptedDecisionInputSchema
>;

export const LegacyMortgageDecisionRecordSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("mortgage"),
  title: z.string().trim().min(1),
  scenarioId: z.string().min(1),
  recordedAt: z.iso.date(),
  status: z.literal("recorded"),
});

export const FinancialDecisionRecordSchema = z.discriminatedUnion("kind", [
  LegacyMortgageDecisionRecordSchema,
  TrackedFinancialDecisionRecordSchema,
  AdoptedDecisionForecastRecordSchema,
]);
export type FinancialDecisionRecord = z.infer<
  typeof FinancialDecisionRecordSchema
>;

export const CreateDecisionRecordInputSchema =
  TrackedFinancialDecisionRecordSchema.omit({
    id: true,
    kind: true,
    observations: true,
    interpretations: true,
    forecast: true,
  }).extend({
    forecast: DecisionForecastSnapshotBaseSchema.omit({
      capturedAt: true,
    }).superRefine(validateForecastLineage),
  });
export type CreateDecisionRecordInput = z.input<
  typeof CreateDecisionRecordInputSchema
>;

export const RecordDecisionObservationInputSchema = z.object({
  decisionId: z.string().min(1),
  checkpointId: z.string().min(1),
  actualAmount: z.number(),
  note: z.string().trim().min(1),
  divergenceSources: z.array(DecisionDivergenceSourceSchema),
});
export type RecordDecisionObservationInput = z.input<
  typeof RecordDecisionObservationInputSchema
>;

export const AddDecisionInterpretationInputSchema = z.object({
  decisionId: z.string().min(1),
  reason: z.string().trim().min(1),
  revisedRationale: z.string().trim().min(1),
  assumptionChanges: DecisionInterpretationSchema.shape.assumptionChanges,
});
export type AddDecisionInterpretationInput = z.input<
  typeof AddDecisionInterpretationInputSchema
>;

export type DecisionReconciliation = {
  checkpoint: DecisionForecastCheckpoint;
  observation: DecisionObservation | null;
  variance: number | null;
  largestDivergenceSources: DecisionDivergenceSource[];
};

export function reconcileDecisionRecord(
  decision: TrackedFinancialDecisionRecord,
): DecisionReconciliation[] {
  const observations = new Map(
    decision.observations.map((observation) => [
      observation.checkpointId,
      observation,
    ]),
  );
  return decision.forecast.checkpoints.map((checkpoint) => {
    const observation = observations.get(checkpoint.id) ?? null;
    return {
      checkpoint,
      observation,
      variance:
        observation == null
          ? null
          : observation.actualAmount - checkpoint.expectedAmount,
      largestDivergenceSources:
        observation?.divergenceSources
          .toSorted(
            (left, right) =>
              Math.abs(right.impactAmount) - Math.abs(left.impactAmount),
          )
          .slice(0, 3) ?? [],
    };
  });
}

// Preserve every event checkpoint and add at most one existing projection
// per month for the next year. Never interpolate a balance between dates.
function monthlyReviews(
  timeline: DecisionScenarioComparison["timeline"],
  today?: string,
) {
  const extra = new Set<string>();
  if (!today) return extra;
  const room = Math.min(
    12,
    4000 - timeline.filter((t) => t.isMaterialDate).length,
  );
  const end = new Date(today);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + 13);
  const until = end.toISOString().slice(0, 10);
  const seen = new Set<string>();
  for (const point of timeline) {
    const month = point.date.slice(0, 7);
    if (extra.size >= room || point.date >= until) break;
    if (month <= today.slice(0, 7) || seen.has(month)) continue;
    seen.add(month);
    if (!point.isMaterialDate) extra.add(point.date);
  }
  return extra;
}

export function buildAdoptDecisionForecastInput(
  repository: AssetTrackerRepository,
  comparison: DecisionScenarioComparison,
  input: {
    title: string;
    reviewFrom?: string;
    calculationVersion: string;
    reserveMonths: number | null;
  },
): AdoptDecisionForecastInput {
  const selectedIds = new Set(comparison.includedDecisionIds);
  const selectedDecisions = repository.futureCashFlows.flatMap((record) =>
    record.kind === "decision" && selectedIds.has(record.id)
      ? [
          {
            id: record.id,
            name: record.name,
            ...(record.planningCaseId == null
              ? {}
              : { planningCaseId: record.planningCaseId }),
          },
        ]
      : [],
  );
  const undecidedDecisions = repository.futureCashFlows.flatMap((record) =>
    record.kind === "decision" &&
    record.status === "considering" &&
    !selectedIds.has(record.id)
      ? [
          {
            id: record.id,
            name: record.name,
            ...(record.planningCaseId == null
              ? {}
              : { planningCaseId: record.planningCaseId }),
          },
        ]
      : [],
  );
  const commitments = repository.futureCashFlows.flatMap((record) =>
    record.kind === "commitment" && record.status === "active"
      ? [{ id: record.id, name: record.name }]
      : [],
  );
  const planningCaseIds = new Set(
    repository.futureCashFlows.flatMap((record) => {
      const included =
        (record.kind === "commitment" && record.status === "active") ||
        selectedIds.has(record.id);
      return included && record.planningCaseId != null
        ? [record.planningCaseId]
        : [];
    }),
  );
  const planningCases = repository.planningCases.flatMap((planningCase) =>
    planningCaseIds.has(planningCase.id)
      ? [{ id: planningCase.id, name: planningCase.name }]
      : [],
  );
  const latestBalances = new Map<
    string,
    (typeof repository.snapshots)[number]
  >();
  for (const snapshot of repository.snapshots) {
    const latest = latestBalances.get(snapshot.accountId);
    if (latest == null || latest.date < snapshot.date) {
      latestBalances.set(snapshot.accountId, snapshot);
    }
  }
  const sourceBalances = Array.from(latestBalances.values()).flatMap(
    (snapshot) => {
      const account = repository.accounts.get(snapshot.accountId);
      return account == null
        ? []
        : [
            {
              accountId: account.id,
              accountName: account.name,
              date: snapshot.date,
              balance: snapshot.balance,
              currency: account.currency,
            },
          ];
    },
  );
  const assumptionSets = repository.forecastAssumptionSets
    .filter(({ status }) => status === "active")
    .map((set) => ({
      id: set.id,
      seriesId: set.seriesId,
      name: set.name,
      version: set.version,
      incomeAssumptionIds: set.assumptions
        .filter(({ kind }) => kind === "income")
        .map(({ id }) => id),
      expenditureAssumptionIds: set.assumptions
        .filter(({ kind }) => kind === "expenditure")
        .map(({ id }) => id),
    }));
  const activeReservePlan = repository.emergencyFundPlans.find(
    ({ status }) => status === "active",
  );
  const rates = Array.from(
    new Map(
      comparison.fundingMechanics.map((mechanic) => [
        `${mechanic.accountId}:${mechanic.annualReturn}`,
        {
          accountId: mechanic.accountId,
          accountName: mechanic.accountName,
          annualRate: mechanic.annualReturn,
          effectiveDate:
            comparison.actions.find(
              (action) => action.accountId === mechanic.accountId,
            )?.date ??
            comparison.timeline[0]?.date ??
            "1970-01-01",
        },
      ]),
    ).values(),
  );
  const actions = comparison.actions.map((action) => {
    const kind = action.kind === "asset-sale" ? "transfer" : action.kind;
    return {
      id: action.id,
      sourceDecisionId: action.sourceDecisionId,
      sourceStageId: action.sourceStageId,
      accountId: action.accountId,
      date: action.date,
      cadence: action.cadence,
      kind,
      name: action.name,
      accountName: action.accountName,
      amount: action.amount,
      currency: action.currency,
    };
  });
  const monthly = monthlyReviews(comparison.timeline, input.reviewFrom);
  const balanceCheckpoints = comparison.timeline
    .filter(({ date, isMaterialDate }) => isMaterialDate || monthly.has(date))
    .map((point) => ({
      date: point.date,
      accounts: point.accountEffects.map((account) => ({
        accountId: account.accountId,
        accountName: account.accountName,
        expectedBalance: account.expectedBalance,
        currency: repository.settings.baseCurrency,
      })),
    }));
  const through = comparison.timeline.at(-1)?.date;
  const target = comparison.fiTarget;
  return AdoptDecisionForecastInputSchema.parse({
    ...(through && target !== undefined
      ? {
          fiProjection: {
            through,
            target: target != null && target > 0 ? target : null,
            expectedDate: comparison.goalDates.expected,
          },
        }
      : {}),
    title: input.title,
    calculationVersion: input.calculationVersion,
    selectedDecisions,
    undecidedDecisions,
    planningCases,
    commitments,
    sourceBalances,
    assumptionSets,
    reservePreference: {
      ...(activeReservePlan == null
        ? {}
        : { emergencyFundPlanId: activeReservePlan.id }),
      coverageMonths: input.reserveMonths,
    },
    rates,
    actions,
    balanceCheckpoints,
  });
}

export type AdoptedActionReconciliation = {
  action: AdoptedForecastAction;
  actualAmount: number | null;
  actualDate: string | null;
  amountVariance: number | null;
  timingVarianceDays: number | null;
};

export type AdoptedBalanceReconciliation = {
  checkpointDate: string;
  accountId: string;
  accountName: string;
  currency: z.infer<typeof CurrencySchema>;
  expectedBalance: number;
  observedBalance: number | null;
  observedAt: string | null;
  variance: number | null;
  // Only available for same-currency cash after known movements reconcile.
  cashResidual?: number;
};

export type AdoptedForecastVarianceSource = {
  kind:
    | "changed-amount"
    | "changed-timing"
    | "household-cash-flow"
    | "market-or-currency"
    | "unexplained"
    | "revised-assumption";
  label: string;
  subject: string;
  amount: number | null;
  decisionId: string | null;
};

export type AdoptedForecastReconciliation = {
  actions: AdoptedActionReconciliation[];
  balances: AdoptedBalanceReconciliation[];
  varianceSources: AdoptedForecastVarianceSource[];
};

function calendarDayDifference(left: string, right: string): number {
  return Math.round(
    (Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) /
      86_400_000,
  );
}

function actualsForAction(
  repository: AssetTrackerRepository,
  action: AdoptedForecastAction,
) {
  const record = repository.futureCashFlows.find(
    ({ id }) => id === action.sourceDecisionId,
  );
  const stage = record?.stages.find(({ id }) => id === action.sourceStageId);
  return stage?.actuals ?? [];
}

function firstBalanceOnOrAfter(
  repository: AssetTrackerRepository,
  accountId: string,
  date: string,
) {
  return repository.snapshots
    .filter(
      (snapshot) => snapshot.accountId === accountId && snapshot.date >= date,
    )
    .toSorted((left, right) => left.date.localeCompare(right.date))[0];
}

type DatedAction = AdoptedActionReconciliation & {
  actuals: ReturnType<typeof actualsForAction>;
};

function reconcileAdoptedActions(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): DatedAction[] {
  return forecast.actions.map((action) => {
    if (action.kind === "saving") {
      return {
        action,
        actuals: [],
        actualAmount: null,
        actualDate: null,
        amountVariance: null,
        timingVarianceDays: null,
      };
    }
    const actuals = actualsForAction(repository, action);
    const actualAmount =
      actuals.length === 0 ? null : settledCashFlowAmount(actuals);
    const actualDate = actuals.reduce<string | null>(
      (latest, item) =>
        latest == null || item.date > latest ? item.date : latest,
      null,
    );
    return {
      action,
      actuals,
      actualAmount,
      actualDate,
      amountVariance:
        actualAmount == null ? null : actualAmount - action.amount,
      timingVarianceDays:
        actualDate == null
          ? null
          : calendarDayDifference(actualDate, action.date),
    };
  });
}

function reconcileAdoptedBalances(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedBalanceReconciliation[] {
  return forecast.balanceCheckpoints
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .flatMap((checkpoint) =>
      checkpoint.accounts.map((account) => {
        const observation = firstBalanceOnOrAfter(
          repository,
          account.accountId,
          checkpoint.date,
        );
        const observedBalance =
          observation == null
            ? null
            : convertAccountAmountAtDate(
                repository,
                account.accountId,
                observation.balance,
                observation.date,
              );
        return {
          checkpointDate: checkpoint.date,
          accountId: account.accountId,
          accountName: account.accountName,
          currency: account.currency,
          expectedBalance: account.expectedBalance,
          observedBalance,
          observedAt: observation?.date ?? null,
          variance:
            observedBalance == null ||
            observation?.date !== checkpoint.date ||
            checkpoint.date <= forecast.adoptedAt.slice(0, 10)
              ? null
              : sumAmounts(observedBalance, -account.expectedBalance),
        };
      }),
    );
}

function actionVarianceSources(
  actions: readonly AdoptedActionReconciliation[],
  repository: AssetTrackerRepository,
): AdoptedForecastVarianceSource[] {
  return actions.flatMap((action) => {
    const sources: AdoptedForecastVarianceSource[] = [];
    if (
      action.amountVariance != null &&
      Math.abs(action.amountVariance) >= 0.01
    ) {
      sources.push({
        kind: "changed-amount",
        label: `${action.action.name} differed from the adopted amount`,
        subject: `${action.action.name} · ${action.actualDate ?? action.action.date}`,
        amount: convertMoneyAtDate(
          repository,
          {
            amount: action.amountVariance,
            currency: action.action.currency,
          },
          action.actualDate ?? action.action.date,
        ),
        decisionId: action.action.sourceDecisionId,
      });
    }
    if (action.timingVarianceDays != null && action.timingVarianceDays !== 0) {
      sources.push({
        kind: "changed-timing",
        label: `${action.action.name} occurred ${Math.abs(action.timingVarianceDays)} days ${action.timingVarianceDays > 0 ? "late" : "early"}`,
        subject: `${action.action.name} · ${action.actualDate ?? action.action.date}`,
        amount: null,
        decisionId: action.action.sourceDecisionId,
      });
    }
    return sources;
  });
}

function householdCashFlowSources(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedForecastVarianceSource[] {
  const sourceBalanceDates = new Map(
    forecast.sourceBalances.map((balance) => [balance.accountId, balance.date]),
  );
  const lastCheckpointDate = forecast.balanceCheckpoints.at(-1)?.date;
  return repository.capitalFlows.flatMap((flow) => {
    const sourceDate = sourceBalanceDates.get(flow.accountId);
    if (
      sourceDate == null ||
      flow.date <= sourceDate ||
      (lastCheckpointDate != null && flow.date > lastCheckpointDate)
    ) {
      return [];
    }
    const amount = convertAccountAmountAtDate(
      repository,
      flow.accountId,
      flow.amount,
      flow.date,
    );
    return [
      {
        kind: "household-cash-flow" as const,
        label: `Recorded household cash flow on ${repository.accounts.get(flow.accountId)?.name ?? flow.accountId}`,
        subject: `${repository.accounts.get(flow.accountId)?.name ?? flow.accountId} · ${flow.date}`,
        amount,
        decisionId: null,
      },
    ];
  });
}

function actionBalanceEffectThrough(
  { action, actuals }: DatedAction,
  balance: AdoptedBalanceReconciliation,
  repository: AssetTrackerRepository,
): number | null {
  if (action.accountId !== balance.accountId || action.kind === "saving")
    return 0;
  const due = action.date <= balance.checkpointDate;
  if (due && !actuals.length) return null;
  const expected = due
    ? convertMoneyAtDate(
        repository,
        { amount: action.amount, currency: action.currency },
        action.date,
      )
    : 0;
  if (expected == null) return null;

  // A stage may settle in instalments, each with its own exchange rate.
  let actual = 0;
  for (const entry of actuals) {
    if (entry.date > balance.checkpointDate) continue;
    const amount = convertMoneyAtDate(
      repository,
      {
        amount: settledCashFlowAmount([entry]),
        currency: action.currency,
      },
      entry.date,
    );
    if (amount == null) return null;
    actual += amount;
  }
  const direction = action.kind === "receipt" ? 1 : -1;
  return direction * (actual - expected);
}

function householdCashFlowEffectThrough(
  forecast: AdoptedDecisionForecastRecord,
  balance: AdoptedBalanceReconciliation,
  repository: AssetTrackerRepository,
): number | null {
  const sourceDate = forecast.sourceBalances.find(
    ({ accountId }) => accountId === balance.accountId,
  )?.date;
  if (sourceDate == null) return 0;
  let total = 0;
  for (const flow of repository.capitalFlows) {
    if (
      flow.accountId !== balance.accountId ||
      flow.date <= sourceDate ||
      flow.date > balance.checkpointDate
    ) {
      continue;
    }
    const amount = convertAccountAmountAtDate(
      repository,
      flow.accountId,
      flow.amount,
      flow.date,
    );
    if (amount == null) return null;
    total += amount;
  }
  return total;
}

function hasMarketOrCurrencyExposure(
  accountId: string,
  repository: AssetTrackerRepository,
): boolean {
  const account = repository.accounts.get(accountId);
  return (
    account != null &&
    (account.currency !== repository.settings.baseCurrency ||
      ["stocks", "bonds", "reits", "crypto", "property"].includes(
        account.assetType,
      ))
  );
}

// Saved checkpoints do not itemise planned transfers. Skip the affected
// interval instead of treating a recorded transfer as recurring cash drift.
function hasUnmatchedTransfer(
  repository: AssetTrackerRepository,
  balance: AdoptedBalanceReconciliation,
  since: string,
) {
  return repository.transfers.some(
    (transfer) =>
      transfer.date > since &&
      transfer.date <= balance.checkpointDate &&
      (transfer.fromAccountId === balance.accountId ||
        transfer.toAccountId === balance.accountId),
  );
}

function explainBalance(
  forecast: AdoptedDecisionForecastRecord,
  actions: readonly DatedAction[],
  balance: AdoptedBalanceReconciliation,
  repository: AssetTrackerRepository,
  since: string,
): {
  balance: AdoptedBalanceReconciliation;
  sources: AdoptedForecastVarianceSource[];
} {
  if (balance.variance == null) return { balance, sources: [] };
  const actionEffects = actions
    .map((action) => actionBalanceEffectThrough(action, balance, repository))
    .filter((amount) => amount !== 0);
  const cashFlowEffect = householdCashFlowEffectThrough(
    forecast,
    balance,
    repository,
  );
  const reliable =
    balance.observedAt === balance.checkpointDate &&
    cashFlowEffect != null &&
    actionEffects.every((amount) => amount != null);
  const explained = reliable
    ? actionEffects.reduce((total, amount) => total + (amount ?? 0), 0) +
      (cashFlowEffect ?? 0)
    : 0;
  const residual = sumAmounts(balance.variance, -explained);
  const account = repository.accounts.get(balance.accountId);
  const reviewed =
    reliable &&
    account?.assetType === "cash" &&
    account.currency === balance.currency &&
    forecast.sourceBalances.some(
      ({ accountId }) => accountId === balance.accountId,
    ) &&
    !hasUnmatchedTransfer(repository, balance, since)
      ? { ...balance, cashResidual: residual }
      : balance;
  if (Math.abs(residual) < 0.01) return { balance: reviewed, sources: [] };
  const marketOrCurrency =
    reliable && hasMarketOrCurrencyExposure(balance.accountId, repository);
  return {
    balance: reviewed,
    sources: [
      {
        kind: marketOrCurrency ? "market-or-currency" : "unexplained",
        label: marketOrCurrency
          ? `${balance.accountName} moved after known cash flows were removed`
          : `${balance.accountName} has a residual balance difference`,
        subject: `${balance.accountName} · ${balance.checkpointDate}`,
        amount: residual,
        decisionId: null,
      },
    ],
  };
}

function assumptionVarianceSources(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedForecastVarianceSource[] {
  const currentSets = new Map(
    repository.forecastAssumptionSets
      .filter(({ status }) => status === "active")
      .map((set) => [set.seriesId, set]),
  );
  return forecast.assumptionSets.flatMap((assumed) => {
    const current = currentSets.get(assumed.seriesId);
    if (current?.id === assumed.id) return [];
    return [
      {
        kind: "revised-assumption" as const,
        label:
          current == null
            ? `${assumed.name} is no longer active`
            : `${assumed.name} changed from version ${assumed.version} to ${current.version}`,
        subject: `${assumed.name} · v${assumed.version}`,
        amount: null,
        decisionId: null,
      },
    ];
  });
}

export function reconcileAdoptedDecisionForecast(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedForecastReconciliation {
  const adoptedCurrency = forecast.balanceCheckpoints
    .flatMap(({ accounts }) => accounts)
    .at(0)?.currency;
  const reconciliationRepository =
    adoptedCurrency == null ||
    adoptedCurrency === repository.settings.baseCurrency
      ? repository
      : {
          ...repository,
          settings: {
            ...repository.settings,
            baseCurrency: adoptedCurrency,
          },
        };
  const actions = reconcileAdoptedActions(forecast, reconciliationRepository);
  const previousDates = new Map(
    forecast.sourceBalances.map((b) => [b.accountId, b.date]),
  );
  const review = reconcileAdoptedBalances(
    forecast,
    reconciliationRepository,
  ).map((balance) => {
    const since =
      previousDates.get(balance.accountId) ?? forecast.adoptedAt.slice(0, 10);
    previousDates.set(balance.accountId, balance.checkpointDate);
    return explainBalance(
      forecast,
      actions,
      balance,
      reconciliationRepository,
      since,
    );
  });
  const balances = review.map((r) => r.balance);
  const varianceSources = [
    ...actionVarianceSources(actions, reconciliationRepository),
    ...householdCashFlowSources(forecast, reconciliationRepository),
    ...review.flatMap((r) => r.sources),
    ...assumptionVarianceSources(forecast, reconciliationRepository),
  ];
  return {
    actions: actions.map(({ actuals: _actuals, ...summary }) => summary),
    balances,
    varianceSources,
  };
}
