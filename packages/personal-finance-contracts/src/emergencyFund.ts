import { z } from "zod";

const AccountIdSchema = z.string().min(1).max(500);

const OptionalTextSchema = z.string().trim().min(1).max(4000).optional();

export const EmergencyFundAccountPolicySchema = z
  .object({
    accountId: AccountIdSchema,
    included: z.boolean(),
    kind: z.enum(["cash", "cash-equivalent"]),
    accessDelayDays: z.int32().min(0).meta({ format: "int32" }),
    capitalRiskRate: z.number().min(0).max(1),
    withdrawalFee: z.number().nonnegative(),
    protectionLimit: z.number().nonnegative().optional(),
    protectionGroup: OptionalTextSchema,
    protectionSourceUrl: z.url().max(2048).optional(),
    notes: OptionalTextSchema,
  })
  .superRefine((policy, context) => {
    if (policy.protectionLimit != null && policy.protectionSourceUrl == null) {
      context.addIssue({
        code: "custom",
        message: "A protection limit needs a source URL",
        path: ["protectionSourceUrl"],
      });
    }
  });
export type EmergencyFundAccountPolicy = z.infer<typeof EmergencyFundAccountPolicySchema>;

export const EmergencyFundStressScenarioSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  name: z.string().trim().min(1).max(4000),
  durationMonths: z.int32().min(1).max(120).meta({ format: "int32" }),
  employmentIncomeLossRate: z.number().min(0).max(1),
  sideIncomeDelayMonths: z.int32().min(0).max(120).meta({ format: "int32" }),
  unexpectedCost: z.number().nonnegative(),
  annualInflationRate: z
    .number()
    .refine((value) => value > -1)
    .meta({ exclusiveMinimum: -1 }),
});
export type EmergencyFundStressScenario = z.infer<typeof EmergencyFundStressScenarioSchema>;

export const EmergencyFundPlanInputSchema = z.object({
  name: z.string().trim().min(1, "Give the reserve plan a name").max(4000),
  essentialMonthlyExpenditure: z.number().nonnegative(),
  annualIrregularEssentialCosts: z.number().nonnegative(),
  monthlyDebtPayments: z.number().nonnegative(),
  employmentMonthlyIncome: z.number().nonnegative(),
  monthlySideIncome: z.number().nonnegative(),
  accessNeedDays: z.int32().min(0).meta({ format: "int32" }),
  missingData: z
    .array(z.string().trim().min(1).max(4000))
    .max(2000)
    .default([])
    .transform((values) => Array.from(new Set(values))),
  coverageMonths: z
    .array(
      z
        .number()
        .max(120)
        .refine((value) => value > 0)
        .meta({ exclusiveMinimum: 0 }),
    )
    .max(2000)
    .min(1, "Choose a reserve target")
    .transform((values) => Array.from(new Set(values)).toSorted((a, b) => a - b)),
  accountPolicies: z
    .array(EmergencyFundAccountPolicySchema)
    .max(2000)
    .superRefine((policies, context) => {
      const seen = new Set<string>();
      for (const policy of policies) {
        if (seen.has(policy.accountId)) {
          context.addIssue({
            code: "custom",
            message: `Account ${policy.accountId} is included more than once`,
          });
        }
        seen.add(policy.accountId);
      }
    }),
  stressScenarios: z.array(EmergencyFundStressScenarioSchema).min(1).max(2000),
});
export type EmergencyFundPlanInput = z.infer<typeof EmergencyFundPlanInputSchema>;

export const EmergencyFundPlanSchema = EmergencyFundPlanInputSchema.extend({
  id: z.string().trim().min(1).max(4000),
  seriesId: z.string().trim().min(1).max(4000),
  version: z.int32().min(1).meta({ format: "int32" }),
  status: z.enum(["active", "superseded"]),
  createdAt: z.iso.datetime({ offset: true }).max(64),
  supersedesId: z.string().trim().min(1).max(4000).optional(),
});
export type EmergencyFundPlan = z.infer<typeof EmergencyFundPlanSchema>;
