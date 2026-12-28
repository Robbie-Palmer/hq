import { z } from "zod";
import { CurrencySchema } from "./currency";
import { OwnershipSchema } from "./ownership";

const AccountIdSchema = z.string().min(1).max(500);
const TextSchema = z.string().trim().min(1).max(4000);
const OptionalTextSchema = TextSchema.optional();
const DateSchema = z.iso.date().max(10);
const TimestampSchema = z.iso.datetime({ offset: true }).max(64);
const VersionSchema = z.number().int().min(1).max(2_147_483_647).meta({ format: "int32" });
const DefaultCurrencySchema = CurrencySchema.default("GBP");

export const ForecastAmountRangeSchema = z
  .object({
    minimum: z.number(),
    expected: z.number(),
    maximum: z.number(),
  })
  .superRefine((range, context) => {
    if (range.minimum > range.expected || range.expected > range.maximum) {
      context.addIssue({
        code: "custom",
        message: "Forecast amounts must run from minimum to expected to maximum",
      });
    }
  })
  .describe("Amounts must satisfy minimum ≤ expected ≤ maximum. Equal values are valid.");
export type ForecastAmountRange = z.infer<typeof ForecastAmountRangeSchema>;

export const ForecastAssumptionSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("manual-take-home"),
  }),
  z.object({
    kind: z.literal("manual"),
  }),
  z.object({
    kind: z.literal("tax-derived"),
    taxYear: TextSchema,
    calculationVersion: TextSchema,
    ruleDatasetVersion: TextSchema,
  }),
]);
export type ForecastAssumptionSource = z.infer<typeof ForecastAssumptionSourceSchema>;

export const ForecastAssumptionBaseSchema = z.object({
  id: TextSchema,
  name: TextSchema,
  kind: z.enum(["income", "expenditure"]),
  startDate: DateSchema,
  endDate: DateSchema.optional(),
  monthlyChange: ForecastAmountRangeSchema,
  currency: DefaultCurrencySchema,
  confidence: z.number().min(0).max(1).optional(),
  ownership: OwnershipSchema,
  accountId: AccountIdSchema.optional(),
  source: ForecastAssumptionSourceSchema,
  sourceNotes: OptionalTextSchema,
});

export const ForecastAssumptionSchema = ForecastAssumptionBaseSchema.superRefine((assumption, context) => {
  if (assumption.endDate != null && assumption.endDate < assumption.startDate) {
    context.addIssue({
      code: "custom",
      message: "An assumption cannot end before it starts",
    });
  }
  if (assumption.kind === "income" && assumption.accountId == null) {
    context.addIssue({
      code: "custom",
      message: "An income change needs a destination account",
    });
  }
  if (assumption.kind === "expenditure" && assumption.source.kind === "manual-take-home") {
    context.addIssue({
      code: "custom",
      message: "Manual take-home is only an income source",
    });
  }
});
export type ForecastAssumption = z.infer<typeof ForecastAssumptionSchema>;

export const MAX_FORECAST_ASSUMPTIONS = 2_000;

export const ForecastAssumptionSetSchema = z.object({
  id: TextSchema,
  seriesId: TextSchema,
  name: TextSchema,
  version: VersionSchema,
  status: z.enum(["active", "superseded"]).default("active"),
  createdAt: TimestampSchema,
  supersedesId: TextSchema.optional(),
  assumptions: z.array(ForecastAssumptionSchema).max(MAX_FORECAST_ASSUMPTIONS).default([]),
});
export type ForecastAssumptionSet = z.infer<typeof ForecastAssumptionSetSchema>;

export const SPENDING_BASELINE_SERIES_ID = "household-spending";

export const SpendingBaselineSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({
    kind: z.literal("reconciled"),
    periodStartDate: DateSchema,
    periodEndDate: DateSchema,
  }),
]);
export type SpendingBaselineSource = z.infer<typeof SpendingBaselineSourceSchema>;

export const SpendingBaselineShapeSchema = z.object({
  id: TextSchema,
  seriesId: TextSchema,
  version: VersionSchema,
  status: z.enum(["active", "superseded"]),
  effectiveDate: DateSchema,
  annualEssentialSpending: z.number().nonnegative(),
  annualDiscretionarySpending: z.number().nonnegative(),
  annualDebtCashFlow: z.number().nonnegative(),
  currency: DefaultCurrencySchema,
  ownership: OwnershipSchema,
  source: SpendingBaselineSourceSchema,
  sourceNotes: OptionalTextSchema,
  createdAt: TimestampSchema,
  supersedesId: TextSchema.optional(),
});

function validateReconciliationPeriod(
  baseline: { source: SpendingBaselineSource },
  context: z.RefinementCtx,
) {
  if (
    baseline.source.kind === "reconciled" &&
    baseline.source.periodStartDate > baseline.source.periodEndDate
  ) {
    context.addIssue({
      code: "custom",
      message: "The reconciliation period cannot end before it starts",
      path: ["source", "periodEndDate"],
    });
  }
}

export const SpendingBaselineSchema = SpendingBaselineShapeSchema.superRefine(validateReconciliationPeriod);
export type SpendingBaseline = z.infer<typeof SpendingBaselineSchema>;

export const SaveSpendingBaselineInputSchema = SpendingBaselineShapeSchema.omit({
  id: true,
  seriesId: true,
  version: true,
  status: true,
  createdAt: true,
  supersedesId: true,
}).superRefine(validateReconciliationPeriod);
export type SaveSpendingBaselineInput = z.input<typeof SaveSpendingBaselineInputSchema>;
