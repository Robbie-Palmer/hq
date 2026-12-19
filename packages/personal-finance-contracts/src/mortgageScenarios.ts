import { z } from "zod";

export const MortgageCalculatorAssumptionsSchema = z.object({
  purchasePrice: z
    .number()
    .refine((value) => value > 0)
    .meta({ exclusiveMinimum: 0 }),
  availableFunds: z.number().nonnegative(),
  depositAmount: z.number().nonnegative(),
  initialAnnualRate: z.number().min(0).max(1),
  termMonths: z.number().int().min(1).max(1200).meta({ format: "int32" }),
  repaymentType: z.enum(["repayment", "interest-only"]),
  accrualStartDate: z.iso.date().max(10).optional(),
  firstPaymentDate: z.iso.date().max(10),
  fixedPeriodEnd: z.iso.date().max(10).optional(),
  followOnAnnualRate: z.number().min(0).max(1),
  additionalRateChanges: z.array(z.object({
    date: z.iso.date().max(10),
    rate: z.number().min(0).max(1),
  })).max(1200).optional(),
  refinanceFee: z.number().nonnegative(),
  purchaseFees: z.number().nonnegative(),
  taxes: z.number().nonnegative(),
  transactionCosts: z.number().nonnegative(),
  monthlyOverpayment: z.number().nonnegative(),
  overpaymentAllowance: z.number().nonnegative(),
  overpaymentChargeRate: z.number().min(0).max(1),
});
export type MortgageCalculatorAssumptions = z.infer<typeof MortgageCalculatorAssumptionsSchema>;

export const MortgageScenarioSourceSchema = z.object({
  mortgageAccountId: z.string().min(1).max(500).optional(),
  propertyAccountId: z.string().min(1).max(500).optional(),
  snapshotDate: z.iso.date().max(10).optional(),
});
export type MortgageScenarioSource = z.infer<typeof MortgageScenarioSourceSchema>;

export const MortgageScenarioSchema = z.object({
  id: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(4000),
  createdAt: z.iso.date().max(10),
  assumptions: MortgageCalculatorAssumptionsSchema,
  source: MortgageScenarioSourceSchema,
  decisionRecordId: z.string().min(1).max(500).optional(),
});
export type MortgageScenario = z.infer<typeof MortgageScenarioSchema>;

export const SaveMortgageScenarioInputSchema = z.object({
  name: z.string().trim().min(1, "Give the scenario a name"),
  assumptions: MortgageCalculatorAssumptionsSchema,
  source: MortgageScenarioSourceSchema,
  recordDecision: z.boolean().default(false),
});
export type SaveMortgageScenarioInput = z.input<typeof SaveMortgageScenarioInputSchema>;
