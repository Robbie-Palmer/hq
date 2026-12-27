import { z } from "zod";

const GrowthCashFlowSchema = z.object({
  id: z.string().max(500),
  label: z.string().max(500),
  kind: z.enum(["contribution", "withdrawal"]),
  amount: z.number(),
  startDate: z.string().max(500),
  frequency: z.enum(["once", "monthly", "quarterly", "yearly"]),
  endDate: z.string().max(500).optional(),
  source: z.enum(["manual", "internal-transfer", "employee-pension", "employer-pension"]).optional(),
  dedupeKey: z.string().max(500).optional(),
});

export const PlannerDraftSchema = z.object({
  id: z.string().max(500),
  name: z.string().max(500),
  startDate: z.string().max(500),
  horizonMonths: z.number(),
  principal: z.number(),
  selectedAccountIds: z.array(z.string().max(500)).max(4000),
  recurringFlow: GrowthCashFlowSchema,
  oneOffFlow: GrowthCashFlowSchema,
  contributionTiming: z.enum(["beginning", "end"]),
  annualReturn: z.number(),
  returnConvention: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("effective-annual") }),
    z.object({
      kind: z.literal("nominal-annual"),
      compoundingPeriods: z.number(),
    }),
  ]),
  returnType: z.enum(["guaranteed-savings", "uncertain-investment"]),
  annualFeeRate: z.number(),
  wrapper: z.enum(["taxable", "isa", "pension"]),
  taxableGrowthTaxRate: z.number(),
  futureInflationRate: z.number(),
  stressReturnDelta: z.number(),
  stressInflationDelta: z.number(),
});

export type PlannerDraft = z.infer<typeof PlannerDraftSchema>;
