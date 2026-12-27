import { z } from "zod";

export const isoDateSchema = z.iso.date();
export const taxYearSchema = z.string().regex(/^\d{4}-\d{2}$/);
export const datasetVersionSchema = z.string().regex(/^\d{4}\.\d{2}\.\d+$/);
export const moneyPenceSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).meta({ format: "int64" });
export const rateBasisPointsSchema = z.number().int().min(0).max(10_000).meta({ format: "int32" });

export const jurisdictionSchema = z.enum([
  "england-and-northern-ireland",
  "scotland",
  "wales",
]);
export const payPeriodSchema = z.enum(["weekly", "monthly"]);
export const payeTaxBasisSchema = z.enum(["cumulative", "non-cumulative"]);
export const legalStatusSchema = z.enum(["enacted", "announced"]);
export const nationalInsuranceCategorySchema = z.string().regex(/^[A-Z]$/);
export const supportedNationalInsuranceCategorySchema = z.literal("A");
export const pensionContributionMethodSchema = z.enum([
  "salary-sacrifice",
  "net-pay",
  "relief-at-source",
]);

export const sourceSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  publisher: z.string().min(1),
  url: z.url(),
  archiveUrl: z.url().nullable(),
  publicationDate: isoDateSchema,
  retrievalDate: isoDateSchema,
  coverageFrom: isoDateSchema,
  coverageTo: isoDateSchema.nullable(),
  sourceContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  snapshotPath: z.string().min(1),
  licence: z.literal("Open Government Licence v3.0"),
  licenceUrl: z.literal(
    "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
  ),
  copyright: z.literal("Crown copyright"),
  attribution: z.string().min(1),
});

const provenanceSchema = z.object({
  sourceIds: z.array(z.string().min(1)).min(1),
  reviewedAt: isoDateSchema,
  reviewNotes: z.string().min(1),
});

const baseRuleSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  taxYear: taxYearSchema,
  legalStatus: legalStatusSchema,
  effectiveFrom: isoDateSchema,
  effectiveTo: isoDateSchema,
  currency: z.literal("GBP"),
  moneyUnit: z.literal("pence"),
  rateUnit: z.literal("basis-points"),
  provenance: provenanceSchema,
});

export const incomeTaxRuleSchema = baseRuleSchema.extend({
  kind: z.literal("income-tax"),
  jurisdictions: z.array(jurisdictionSchema).min(1),
  incomeScope: z.literal("employment-non-savings-non-dividend"),
  calculationScope: z.literal("annual-liability"),
  standardPersonalAllowancePence: moneyPenceSchema,
  personalAllowanceTaper: z.object({
    adjustedNetIncomeStartsAtPence: moneyPenceSchema,
    allowanceReductionPence: moneyPenceSchema.positive(),
    perExcessIncomePence: moneyPenceSchema.positive(),
  }),
  bands: z
    .array(
      z.object({
        name: z.string().min(1),
        rateBasisPoints: rateBasisPointsSchema,
        widthPence: moneyPenceSchema.positive().nullable(),
      }),
    )
    .min(1),
});

const payPeriodValuesSchema = z.object({
  weekly: moneyPenceSchema,
  monthly: moneyPenceSchema,
});

export const nationalInsuranceRuleSchema = baseRuleSchema.extend({
  kind: z.literal("class-1-national-insurance"),
  category: supportedNationalInsuranceCategorySchema,
  employmentType: z.literal("employee-not-director"),
  thresholds: z.object({
    lowerEarningsLimitPence: payPeriodValuesSchema,
    primaryThresholdPence: payPeriodValuesSchema,
    upperEarningsLimitPence: payPeriodValuesSchema,
  }),
  rates: z.object({
    atOrBelowPrimaryThresholdBasisPoints: rateBasisPointsSchema,
    primaryToUpperBasisPoints: rateBasisPointsSchema,
    aboveUpperBasisPoints: rateBasisPointsSchema,
  }),
});

const pensionMethodSchema = z.object({
  method: pensionContributionMethodSchema,
  memberContribution: z.boolean(),
  reducesContractualCashPay: z.boolean(),
  deductedBeforeIncomeTax: z.boolean(),
  deductedBeforeEmployeeNationalInsurance: z.boolean(),
  providerReliefBasisPoints: rateBasisPointsSchema,
  furtherReliefMayRequireClaim: z.boolean(),
});

export const pensionPayPeriodSchema = z.enum([
  "weekly",
  "fortnightly",
  "four-weekly",
  "monthly",
  "quarterly",
  "half-yearly",
  "annual",
]);

const qualifyingEarningsBandSchema = z.object({
  lowerPence: moneyPenceSchema,
  upperPence: moneyPenceSchema,
});

const qualifyingEarningsBandsSchema = z.object({
  weekly: qualifyingEarningsBandSchema,
  fortnightly: qualifyingEarningsBandSchema,
  "four-weekly": qualifyingEarningsBandSchema,
  monthly: qualifyingEarningsBandSchema,
  quarterly: qualifyingEarningsBandSchema,
  "half-yearly": qualifyingEarningsBandSchema,
  annual: qualifyingEarningsBandSchema,
});

export const pensionRuleSchema = baseRuleSchema.extend({
  kind: z.literal("pension"),
  jurisdictions: z.array(jurisdictionSchema).min(1),
  reliefLimit: z.object({
    relevantUkEarningsPercent: z.literal(100),
    basicAmountPence: moneyPenceSchema,
  }),
  annualAllowancePence: moneyPenceSchema,
  annualAllowanceNotes: z.array(z.string().min(1)).min(1),
  taperedAnnualAllowance: z
    .object({
      thresholdIncomeLimitPence: moneyPenceSchema,
      adjustedIncomeLimitPence: moneyPenceSchema,
      minimumAllowancePence: moneyPenceSchema,
    })
    .nullable(),
  moneyPurchaseAnnualAllowancePence: moneyPenceSchema,
  methods: z.array(pensionMethodSchema).length(3),
  qualifyingEarnings: z.object({
    bands: qualifyingEarningsBandsSchema,
    includedComponents: z.array(
      z.enum([
        "salary",
        "wages",
        "commission",
        "bonus",
        "overtime",
        "statutory-sick-pay",
        "statutory-maternity-pay",
        "statutory-paternity-pay",
        "statutory-adoption-pay",
        "statutory-shared-parental-pay",
        "statutory-parental-bereavement-pay",
        "statutory-neonatal-care-pay",
      ]),
    ).min(10),
  }),
});

export const householdTaxRuleSchema = baseRuleSchema.extend({
  kind: z.literal("household-tax"),
  jurisdictions: z.array(jurisdictionSchema).min(1),
  dividendAllowancePence: moneyPenceSchema,
  dividendRates: z.object({
    basicBasisPoints: rateBasisPointsSchema,
    higherBasisPoints: rateBasisPointsSchema,
    additionalBasisPoints: rateBasisPointsSchema,
  }),
  savings: z.object({
    startingRateLimitPence: moneyPenceSchema,
    personalSavingsAllowancePence: z.object({
      basic: moneyPenceSchema,
      higher: moneyPenceSchema,
      additional: moneyPenceSchema,
    }),
    rates: z.object({
      basicBasisPoints: rateBasisPointsSchema,
      higherBasisPoints: rateBasisPointsSchema,
      additionalBasisPoints: rateBasisPointsSchema,
    }),
  }),
  capitalGains: z.object({
    annualExemptAmountPence: moneyPenceSchema,
    basicRateBasisPoints: rateBasisPointsSchema,
    higherRateBasisPoints: rateBasisPointsSchema,
  }),
  isaAnnualAllowancePence: moneyPenceSchema,
});

export const datasetSchema = z.object({
  datasetVersion: datasetVersionSchema,
  releasedAt: isoDateSchema,
  supersedes: z.string().nullable(),
  corrections: z.array(
    z.object({
      ruleId: z.string().min(1),
      description: z.string().min(1),
    }),
  ),
  dataLicence: z.object({
    name: z.literal("Open Government Licence v3.0"),
    url: z.literal(
      "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    ),
    copyright: z.literal("Crown copyright"),
    attribution: z.string().min(1),
  }),
  sources: z.array(sourceSchema).min(1),
  incomeTax: z.array(incomeTaxRuleSchema).min(1),
  nationalInsurance: z.array(nationalInsuranceRuleSchema).min(1),
  pensions: z.array(pensionRuleSchema).min(1),
  householdTax: z.array(householdTaxRuleSchema).min(1),
});

export type RuleDataset = z.infer<typeof datasetSchema>;
export type Jurisdiction = z.infer<typeof jurisdictionSchema>;
export type PayPeriod = z.infer<typeof payPeriodSchema>;
export type PensionContributionMethod = z.infer<
  typeof pensionContributionMethodSchema
>;
export type PensionPayPeriod = z.infer<typeof pensionPayPeriodSchema>;
