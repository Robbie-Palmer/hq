import { z } from "zod";
import { CurrencySchema } from "./currency";

export const DecisionLineageKindSchema = z.enum(["financial-fact", "rate", "tax-rule", "assumption"]);
export type DecisionLineageKind = z.infer<typeof DecisionLineageKindSchema>;

export const DecisionLineageItemSchema = z.object({
  id: z.string().min(1).max(500),
  kind: DecisionLineageKindSchema,
  label: z.string().trim().min(1).max(4000),
  value: z.string().trim().min(1).max(4000),
  source: z.string().trim().min(1).max(4000),
  validAt: z.iso.date().max(10),
  version: z.string().trim().min(1).max(4000).optional(),
});
export type DecisionLineageItem = z.infer<typeof DecisionLineageItemSchema>;

export const DecisionForecastCheckpointSchema = z.object({
  id: z.string().min(1).max(500),
  label: z.string().trim().min(1).max(4000),
  dueDate: z.iso.date().max(10),
  expectedAmount: z.number(),
  currency: CurrencySchema,
});
export type DecisionForecastCheckpoint = z.infer<typeof DecisionForecastCheckpointSchema>;

const DecisionForecastSnapshotBaseSchema = z.object({
  capturedAt: z.iso.datetime({ offset: true }).max(64),
  calculationVersion: z.string().trim().min(1).max(4000),
  lineage: z.array(DecisionLineageItemSchema).min(4).max(4000),
  checkpoints: z.array(DecisionForecastCheckpointSchema).min(1).max(4000),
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
export type DecisionForecastSnapshot = z.infer<typeof DecisionForecastSnapshotSchema>;

export const DecisionDivergenceSourceSchema = z.object({
  kind: z.enum(["changed-assumption", "changed-reality"]),
  label: z.string().trim().min(1).max(4000),
  impactAmount: z.number(),
});
export type DecisionDivergenceSource = z.infer<typeof DecisionDivergenceSourceSchema>;

export const DecisionObservationSchema = z.object({
  id: z.string().min(1).max(500),
  checkpointId: z.string().min(1).max(500),
  observedAt: z.iso.datetime({ offset: true }).max(64),
  actualAmount: z.number(),
  note: z.string().trim().min(1).max(4000),
  divergenceSources: z.array(DecisionDivergenceSourceSchema).max(4000),
});
export type DecisionObservation = z.infer<typeof DecisionObservationSchema>;

export const DecisionInterpretationSchema = z.object({
  id: z.string().min(1).max(500),
  createdAt: z.iso.datetime({ offset: true }).max(64),
  reason: z.string().trim().min(1).max(4000),
  revisedRationale: z.string().trim().min(1).max(4000),
  assumptionChanges: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(4000),
        previousValue: z.string().trim().min(1).max(4000),
        revisedValue: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(4000),
});
export type DecisionInterpretation = z.infer<typeof DecisionInterpretationSchema>;

export const TrackedFinancialDecisionRecordSchema = z.object({
  id: z.string().min(1).max(500),
  kind: z.literal("tracked"),
  question: z.string().trim().min(1).max(4000),
  decisionDate: z.iso.date().max(10),
  selectedScenario: z.object({
    id: z.string().min(1).max(500),
    label: z.string().trim().min(1).max(4000),
  }),
  rationale: z.string().trim().min(1).max(4000),
  action: z.string().trim().min(1).max(4000),
  forecast: DecisionForecastSnapshotSchema,
  observations: z.array(DecisionObservationSchema).max(4000).default([]),
  interpretations: z.array(DecisionInterpretationSchema).max(4000).default([]),
});
export type TrackedFinancialDecisionRecord = z.infer<typeof TrackedFinancialDecisionRecordSchema>;

const AdoptedDecisionReferenceSchema = z.object({
  id: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(4000),
  planningCaseId: z.string().min(1).max(500).optional(),
});

const AdoptedPlanningCaseReferenceSchema = z.object({
  id: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(4000),
});

const AdoptedCommitmentReferenceSchema = z.object({
  id: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(4000),
});

const AdoptedSourceBalanceSchema = z.object({
  accountId: z.string().min(1).max(500),
  accountName: z.string().trim().min(1).max(4000),
  date: z.iso.date().max(10),
  balance: z.number(),
  currency: CurrencySchema,
});

const AdoptedAssumptionSetReferenceSchema = z.object({
  id: z.string().min(1).max(500),
  seriesId: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(4000),
  version: z.number().int().min(1).max(2_147_483_647).meta({ format: "int32" }),
  incomeAssumptionIds: z.array(z.string().min(1).max(500)).max(4000),
  expenditureAssumptionIds: z.array(z.string().min(1).max(500)).max(4000),
});

const AdoptedRateReferenceSchema = z.object({
  accountId: z.string().min(1).max(500),
  accountName: z.string().trim().min(1).max(4000),
  annualRate: z
    .number()
    .refine((value) => value > -1)
    .meta({ exclusiveMinimum: -1 }),
  effectiveDate: z.iso.date().max(10),
});

export const AdoptedForecastActionSchema = z.object({
  id: z.string().min(1).max(500),
  sourceDecisionId: z.string().min(1).max(500),
  sourceStageId: z.string().min(1).max(500),
  accountId: z.string().min(1).max(500),
  date: z.iso.date().max(10),
  cadence: z.enum(["once", "monthly"]),
  kind: z.enum(["saving", "transfer", "payment", "receipt"]),
  name: z.string().trim().min(1).max(4000),
  accountName: z.string().trim().min(1).max(4000),
  amount: z.number().nonnegative(),
  currency: CurrencySchema,
});
export type AdoptedForecastAction = z.infer<typeof AdoptedForecastActionSchema>;

const AdoptedBalanceCheckpointSchema = z.object({
  date: z.iso.date().max(10),
  accounts: z
    .array(
      z.object({
        accountId: z.string().min(1).max(500),
        accountName: z.string().trim().min(1).max(4000),
        expectedBalance: z.number(),
        currency: CurrencySchema,
      }),
    )
    .max(4000),
});

const AdoptedDecisionReviewSchema = z.object({
  id: z.string().min(1).max(500),
  decisionId: z.string().min(1).max(500),
  requestedAt: z.iso.datetime({ offset: true }).max(64),
  reason: z.string().trim().min(1).max(4000),
});

export const AdoptedDecisionForecastRecordSchema = z.object({
  id: z.string().min(1).max(500),
  kind: z.literal("adopted-forecast"),
  title: z.string().trim().min(1).max(4000),
  adoptedAt: z.iso.datetime({ offset: true }).max(64),
  calculationVersion: z.string().trim().min(1).max(4000),
  fiProjection: z.object({
    target: z.number().positive().meta({ exclusiveMinimum: 0 }).nullable(),
    through: z.iso.date().max(10),
    expectedDate: z.iso.date().max(10).nullable(),
  }).refine(({ target, through, expectedDate }) =>
    expectedDate == null || (target != null && expectedDate <= through),
    "A projected FI date requires a target and must fall within the forecast",
  ).optional(),
  selectedDecisions: z.array(AdoptedDecisionReferenceSchema).min(1).max(4000),
  undecidedDecisions: z.array(AdoptedDecisionReferenceSchema).max(4000),
  planningCases: z.array(AdoptedPlanningCaseReferenceSchema).max(4000),
  commitments: z.array(AdoptedCommitmentReferenceSchema).max(4000),
  sourceBalances: z.array(AdoptedSourceBalanceSchema).min(1).max(4000),
  assumptionSets: z.array(AdoptedAssumptionSetReferenceSchema).max(4000),
  reservePreference: z.object({
    emergencyFundPlanId: z.string().min(1).max(500).optional(),
    coverageMonths: z.number().nonnegative().nullable(),
  }),
  rates: z.array(AdoptedRateReferenceSchema).max(4000),
  actions: z.array(AdoptedForecastActionSchema).max(4000),
  balanceCheckpoints: z.array(AdoptedBalanceCheckpointSchema).min(1).max(4000),
  reviews: z.array(AdoptedDecisionReviewSchema).max(4000).default([]),
});
export type AdoptedDecisionForecastRecord = z.infer<typeof AdoptedDecisionForecastRecordSchema>;

export const AdoptDecisionForecastInputSchema = AdoptedDecisionForecastRecordSchema.omit({
  id: true,
  kind: true,
  adoptedAt: true,
  reviews: true,
});
export type AdoptDecisionForecastInput = z.input<typeof AdoptDecisionForecastInputSchema>;

export const RevisitAdoptedDecisionInputSchema = z.object({
  forecastId: z.string().min(1).max(500),
  decisionId: z.string().min(1).max(500),
  reason: z.string().trim().min(1).max(4000),
});
export type RevisitAdoptedDecisionInput = z.input<typeof RevisitAdoptedDecisionInputSchema>;

export const LegacyMortgageDecisionRecordSchema = z.object({
  id: z.string().min(1).max(500),
  kind: z.literal("mortgage"),
  title: z.string().trim().min(1).max(4000),
  scenarioId: z.string().min(1).max(500),
  recordedAt: z.iso.date().max(10),
  status: z.literal("recorded"),
});

export const FinancialDecisionRecordSchema = z.discriminatedUnion("kind", [
  LegacyMortgageDecisionRecordSchema,
  TrackedFinancialDecisionRecordSchema,
  AdoptedDecisionForecastRecordSchema,
]);
export type FinancialDecisionRecord = z.infer<typeof FinancialDecisionRecordSchema>;

export const CreateDecisionRecordInputSchema = TrackedFinancialDecisionRecordSchema.omit({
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
export type CreateDecisionRecordInput = z.input<typeof CreateDecisionRecordInputSchema>;

export const RecordDecisionObservationInputSchema = z.object({
  decisionId: z.string().min(1).max(500),
  checkpointId: z.string().min(1).max(500),
  actualAmount: z.number(),
  note: z.string().trim().min(1).max(4000),
  divergenceSources: z.array(DecisionDivergenceSourceSchema).max(4000),
});
export type RecordDecisionObservationInput = z.input<typeof RecordDecisionObservationInputSchema>;

export const AddDecisionInterpretationInputSchema = z.object({
  decisionId: z.string().min(1).max(500),
  reason: z.string().trim().min(1).max(4000),
  revisedRationale: z.string().trim().min(1).max(4000),
  assumptionChanges: DecisionInterpretationSchema.shape.assumptionChanges,
});
export type AddDecisionInterpretationInput = z.input<typeof AddDecisionInterpretationInputSchema>;
