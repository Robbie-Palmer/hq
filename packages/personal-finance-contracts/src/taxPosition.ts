import { z } from "zod";

const EvidenceSchema = z.object({
  kind: z.enum(["observed", "assumption"]),
  timing: z.enum(["to-date", "year-end"]).optional(),
  sourceRecordId: z.string().trim().min(1).max(4000),
  detail: z.string().trim().min(1).max(4000),
});

export const TaxProfileSchema = z.object({
  memberId: z.string().trim().min(1).max(4000),
  jurisdiction: z.enum(["england-and-northern-ireland", "scotland", "wales"]),
  residence: z.enum(["full-year-uk", "partial-year", "non-uk"]),
  hasTaxableBenefits: z.boolean(),
  nationalInsuranceCategory: z.string().trim().min(1).max(4000),
  isCompanyDirector: z.boolean(),
  flexiblyAccessedPension: z.boolean(),
  evidence: EvidenceSchema,
});
export type TaxProfile = z.infer<typeof TaxProfileSchema>;

export const TaxProfileSetupSchema = TaxProfileSchema.omit({ evidence: true });
export type TaxProfileSetup = z.infer<typeof TaxProfileSetupSchema>;

const TaxIncomeSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  memberId: z.string().trim().min(1).max(4000),
  date: z.iso.date().max(10),
  accountId: z.string().trim().min(1).max(4000).optional(),
  employmentId: z.string().trim().min(1).max(4000).optional(),
  kind: z.enum(["employment", "savings-interest", "dividend"]),
  amountPence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).meta({ format: "int64" }),
  evidence: EvidenceSchema,
  correctsId: z.string().trim().min(1).max(4000).optional(),
});

const TaxDisposalSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  memberId: z.string().trim().min(1).max(4000),
  date: z.iso.date().max(10),
  accountId: z.string().trim().min(1).max(4000),
  proceedsPence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).meta({ format: "int64" }),
  allowableCostPence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).meta({ format: "int64" }),
  lossesAppliedPence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).meta({ format: "int64" }),
  claimsRelief: z.boolean(),
  evidence: EvidenceSchema,
  correctsId: z.string().trim().min(1).max(4000).optional(),
});

const TaxContributionSchema = z.object({
  id: z.string().trim().min(1).max(4000),
  memberId: z.string().trim().min(1).max(4000),
  date: z.iso.date().max(10),
  accountId: z.string().trim().min(1).max(4000),
  kind: z.enum(["isa", "pension"]),
  amountPence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).meta({ format: "int64" }),
  pensionMethod: z.enum(["salary-sacrifice", "net-pay", "relief-at-source"]).optional(),
  employerContribution: z.boolean().optional(),
  evidence: EvidenceSchema,
  correctsId: z.string().trim().min(1).max(4000).optional(),
});

export const TaxPositionDataSchema = z.object({
  taxYear: z
    .string()
    .max(7)
    .regex(/^\d{4}-\d{2}$/),
  profiles: z.array(TaxProfileSchema).max(4000),
  income: z.array(TaxIncomeSchema).max(4000),
  disposals: z.array(TaxDisposalSchema).max(4000),
  contributions: z.array(TaxContributionSchema).max(4000),
  unsupportedCases: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(4000),
        detail: z.string().trim().min(1).max(4000),
      }),
    )
    .max(4000),
});
export type TaxPositionData = z.infer<typeof TaxPositionDataSchema>;
