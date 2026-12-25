import { z } from "zod";
import { CurrencySchema } from "./currency";
import { OwnershipSchema } from "./ownership";

const PositiveAmountSchema = z
  .number()
  .refine((value) => value > 0)
  .meta({ exclusiveMinimum: 0 });
const AccountIdSchema = z.string().min(1).max(500);

const OptionalTextSchema = z.string().trim().min(1).max(4000).optional();
const LabelsSchema = z
  .array(z.string().trim().min(1).max(4000))
  .max(2000)
  .default([])
  .transform((labels) => Array.from(new Set(labels)));

export const FutureCashFlowDirectionSchema = z.enum(["payment", "receipt"]);
export type FutureCashFlowDirection = z.infer<typeof FutureCashFlowDirectionSchema>;

export const ActualCashFlowDirectionSchema = z.enum(["payment", "refund", "receipt", "return"]);
export type ActualCashFlowDirection = z.infer<typeof ActualCashFlowDirectionSchema>;

export const ActualCashFlowSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  date: z.iso.date().max(10),
  amount: PositiveAmountSchema,
  direction: ActualCashFlowDirectionSchema,
});
export type ActualCashFlow = z.infer<typeof ActualCashFlowSchema>;

const CashFlowDeductionSchema = z.object({
  label: z.string().trim().min(1).max(4000),
  amount: z.number().nonnegative(),
});

export const CashFlowAmountBreakdownSchema = z
  .object({
    grossAmount: PositiveAmountSchema,
    taxAmount: z.number().nonnegative().default(0),
    feeAmount: z.number().nonnegative().default(0),
    deductions: z.array(CashFlowDeductionSchema).max(2000).default([]),
    netAmount: PositiveAmountSchema,
    sourceNotes: OptionalTextSchema,
    calculationLineage: z.array(z.string().trim().min(1).max(4000)).max(2000).default([]),
  })
  .superRefine((breakdown, context) => {
    const calculatedNet =
      breakdown.grossAmount -
      breakdown.taxAmount -
      breakdown.feeAmount -
      breakdown.deductions.reduce((total, item) => total + item.amount, 0);
    if (Math.abs(calculatedNet - breakdown.netAmount) > 0.005) {
      context.addIssue({
        code: "custom",
        message: "Gross amount less tax, fees, and deductions must equal net cash",
      });
    }
  });
export type CashFlowAmountBreakdown = z.infer<typeof CashFlowAmountBreakdownSchema>;

const StageCommonShape = {
  id: z.string().trim().min(1).max(4000),
  name: OptionalTextSchema,
  actuals: z.array(ActualCashFlowSchema).max(2000).default([]),
  amountBreakdown: CashFlowAmountBreakdownSchema.optional(),
};

const PaymentEndpointShape = {
  direction: z.literal("payment").default("payment"),
  fromAccountId: AccountIdSchema,
};

const ReceiptEndpointShape = {
  direction: z.literal("receipt"),
  toAccountId: AccountIdSchema,
};

function validateActualDirections(
  direction: FutureCashFlowDirection,
  actuals: readonly ActualCashFlow[],
  context: z.RefinementCtx,
) {
  const valid =
    direction === "payment"
      ? new Set<ActualCashFlowDirection>(["payment", "refund"])
      : new Set<ActualCashFlowDirection>(["receipt", "return"]);
  for (const actual of actuals) {
    if (!valid.has(actual.direction)) {
      context.addIssue({
        code: "custom",
        message: `Actual ${actual.direction} does not match a ${direction} stage`,
      });
    }
  }
}

function validateBreakdown(
  expectedNet: number,
  breakdown: CashFlowAmountBreakdown | undefined,
  context: z.RefinementCtx,
) {
  if (breakdown != null && Math.abs(breakdown.netAmount - expectedNet) > 0.005) {
    context.addIssue({
      code: "custom",
      message: "The amount breakdown net cash must equal the stage amount",
    });
  }
}

const CommitmentAmountShape = {
  dueDate: z.iso.date().max(10),
  amount: PositiveAmountSchema,
};

const PaymentCommitmentStageSchema = z
  .object({
    ...StageCommonShape,
    ...PaymentEndpointShape,
    ...CommitmentAmountShape,
  })
  .superRefine((stage, context) => {
    validateActualDirections(stage.direction, stage.actuals, context);
    validateBreakdown(stage.amount, stage.amountBreakdown, context);
  });

const ReceiptCommitmentStageSchema = z
  .object({
    ...StageCommonShape,
    ...ReceiptEndpointShape,
    ...CommitmentAmountShape,
  })
  .superRefine((stage, context) => {
    validateActualDirections(stage.direction, stage.actuals, context);
    validateBreakdown(stage.amount, stage.amountBreakdown, context);
  });

export const CommitmentStageSchema = z.union([PaymentCommitmentStageSchema, ReceiptCommitmentStageSchema]);
export type CommitmentStage = z.infer<typeof CommitmentStageSchema>;

const DecisionAmountShape = {
  groupId: z.string().trim().min(1).max(4000).optional(),
  earliestDate: z.iso.date().max(10).optional(),
  expectedDate: z.iso.date().max(10),
  latestDate: z.iso.date().max(10).optional(),
  minimumAmount: z.number().nonnegative(),
  expectedAmount: PositiveAmountSchema,
  maximumAmount: PositiveAmountSchema,
};

const PaymentDecisionStageBaseSchema = z.object({
  ...StageCommonShape,
  ...PaymentEndpointShape,
  ...DecisionAmountShape,
});

const ReceiptDecisionStageBaseSchema = z.object({
  ...StageCommonShape,
  ...ReceiptEndpointShape,
  ...DecisionAmountShape,
});

type DecisionStageCandidate =
  | z.infer<typeof PaymentDecisionStageBaseSchema>
  | z.infer<typeof ReceiptDecisionStageBaseSchema>;

function validateDecisionStage(stage: DecisionStageCandidate, context: z.RefinementCtx) {
  if (stage.minimumAmount > stage.expectedAmount || stage.expectedAmount > stage.maximumAmount) {
    context.addIssue({
      code: "custom",
      message: "Decision amounts must run from minimum to expected to maximum",
    });
  }
  if (
    (stage.earliestDate != null && stage.earliestDate > stage.expectedDate) ||
    (stage.latestDate != null && stage.expectedDate > stage.latestDate)
  ) {
    context.addIssue({
      code: "custom",
      message: "Decision dates must run from earliest to expected to latest",
    });
  }
  validateActualDirections(stage.direction, stage.actuals, context);
  validateBreakdown(stage.expectedAmount, stage.amountBreakdown, context);
}

const PaymentDecisionStageSchema = PaymentDecisionStageBaseSchema.superRefine(validateDecisionStage);
const ReceiptDecisionStageSchema = ReceiptDecisionStageBaseSchema.superRefine(validateDecisionStage);

export const DecisionStageSchema = z.union([PaymentDecisionStageSchema, ReceiptDecisionStageSchema]);
export type DecisionStage = z.infer<typeof DecisionStageSchema>;

export const DecisionStageGroupUnresolvedCostSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  name: z.string().trim().min(1).max(4000),
  amount: PositiveAmountSchema.optional(),
  date: z.iso.date().max(10).optional(),
});
export type DecisionStageGroupUnresolvedCost = z.infer<typeof DecisionStageGroupUnresolvedCostSchema>;

export const DecisionStageGroupSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  name: z.string().trim().min(1).max(4000),
  status: z.enum(["considering", "committed"]),
  unresolvedCosts: z.array(DecisionStageGroupUnresolvedCostSchema).max(2000).optional(),
});
export type DecisionStageGroup = z.infer<typeof DecisionStageGroupSchema>;

const FutureCashFlowBaseShape = {
  id: z.string().trim().min(1).max(4000),
  name: z.string().trim().min(1).max(4000),
  description: OptionalTextSchema,
  planningCaseId: z.string().trim().min(1).max(4000).optional(),
  labels: LabelsSchema,
  currency: CurrencySchema.default("GBP"),
  notes: OptionalTextSchema,
};

export const CommitmentSchema = z.object({
  ...FutureCashFlowBaseShape,
  kind: z.literal("commitment"),
  counterparty: OptionalTextSchema,
  status: z.enum(["active", "cancelled"]).default("active"),
  changeability: z.enum(["fixed", "variable"]).default("fixed"),
  refundable: z.boolean().default(false),
  stages: z.array(CommitmentStageSchema).min(1).max(2000),
});
export type Commitment = z.infer<typeof CommitmentSchema>;

export const CashFlowDecisionSchema = z.object({
  ...FutureCashFlowBaseShape,
  kind: z.literal("decision"),
  costSharing: OwnershipSchema.optional(),
  status: z.enum(["considering", "selected", "declined"]).default("considering"),
  importance: OptionalTextSchema,
  confidence: z.number().min(0).max(1).optional(),
  reversibility: z.enum(["reversible", "partly-reversible", "irreversible"]).default("reversible"),
  dependencyIds: z.array(z.string().trim().min(1).max(4000)).max(2000).default([]),
  alternativeToIds: z.array(z.string().trim().min(1).max(4000)).max(2000).default([]),
  groups: z.array(DecisionStageGroupSchema).max(2000).optional(),
  stages: z.array(DecisionStageSchema).min(1).max(2000),
});
export type CashFlowDecision = z.infer<typeof CashFlowDecisionSchema>;

export const FutureCashFlowSchema = z.discriminatedUnion("kind", [CommitmentSchema, CashFlowDecisionSchema]);
export type FutureCashFlow = z.infer<typeof FutureCashFlowSchema>;
