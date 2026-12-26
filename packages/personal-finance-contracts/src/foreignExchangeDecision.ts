import { z } from "zod";
import { CurrencySchema } from "./currency";

export const ForeignExchangeSourceSchema = z.object({
  provider: z.string().trim().min(1, "Source provider is required").max(4000),
  label: z.string().trim().min(1, "Source label is required").max(4000),
  url: z.url("Enter a valid source URL").max(2048),
  observedAt: z.iso.datetime({ offset: true }).max(64),
});
export type ForeignExchangeSource = z.infer<typeof ForeignExchangeSourceSchema>;

const SourcedRateSchema = z.object({
  rate: z
    .number()
    .refine((value) => value > 0)
    .meta({ exclusiveMinimum: 0 }),
  source: ForeignExchangeSourceSchema,
});

export const ForeignExchangeDecisionInputSchema = z
  .object({
    amount: z
      .number()
      .refine((value) => value > 0)
      .meta({ exclusiveMinimum: 0 }),
    sourceCurrency: CurrencySchema,
    targetCurrency: CurrencySchema,
    comparedAt: z.iso.datetime({ offset: true }).max(64),
    referenceRate: SourcedRateSchema,
    providerQuote: SourcedRateSchema.extend({
      fixedFee: z.number().nonnegative(),
      percentageFee: z.number().min(0).max(100),
    }),
    futureRate: z
      .number()
      .refine((value) => value > 0)
      .meta({ exclusiveMinimum: 0 }),
    stressRate: z
      .number()
      .refine((value) => value > 0)
      .meta({ exclusiveMinimum: 0 }),
    stagedNowPercentage: z
      .number()
      .refine((value) => value > 0 && value < 100)
      .meta({ exclusiveMinimum: 0, exclusiveMaximum: 100 }),
  })
  .superRefine((input, context) => {
    if (input.sourceCurrency === input.targetCurrency) {
      context.addIssue({
        code: "custom",
        message: "Conversion currencies must differ",
        path: ["targetCurrency"],
      });
    }
    for (const [key, source] of [
      ["referenceRate", input.referenceRate.source],
      ["providerQuote", input.providerQuote.source],
    ] as const) {
      if (source.observedAt > input.comparedAt) {
        context.addIssue({
          code: "custom",
          message: "Source time cannot be later than the comparison",
          path: [key, "source", "observedAt"],
        });
      }
    }
  });
export type ForeignExchangeDecisionInput = z.infer<typeof ForeignExchangeDecisionInputSchema>;

export const ForeignExchangeScenarioIdSchema = z.enum([
  "now",
  "delay-future",
  "delay-stress",
  "staged-future",
  "staged-stress",
]);
export type ForeignExchangeScenarioId = z.infer<typeof ForeignExchangeScenarioIdSchema>;

export const ForeignExchangeReconciliationSchema = z.object({
  completedAt: z.iso.datetime({ offset: true }).max(64),
  sourceAmount: z
    .number()
    .refine((value) => value > 0)
    .meta({ exclusiveMinimum: 0 }),
  targetAmount: z.number().nonnegative(),
  sourceFees: z.number().nonnegative(),
  note: z.string().trim().min(1).max(4000),
});
export type ForeignExchangeReconciliation = z.infer<typeof ForeignExchangeReconciliationSchema>;

export const ForeignExchangeDecisionRecordSchema = z.object({
  id: z.string().min(1).max(500),
  savedAt: z.iso.datetime({ offset: true }).max(64),
  selectedScenarioId: ForeignExchangeScenarioIdSchema,
  rationale: z.string().trim().min(1).max(4000),
  assumptions: ForeignExchangeDecisionInputSchema,
  expectedNetProceeds: z.number().nonnegative(),
  reconciliation: ForeignExchangeReconciliationSchema.optional(),
});
export type ForeignExchangeDecisionRecord = z.infer<typeof ForeignExchangeDecisionRecordSchema>;
