import { PropertyProfileSchema } from "./property";
import { z } from "zod";
import { CurrencySchema } from "./currency";
import { PlanningCaseSchema } from "planning-case-domain/model";
import { PositionSchema } from "./positions";
import { HouseholdRelationshipSchema } from "./householdRelationships";
import { AccountWrapperSchema } from "./accountWrapper";
import { SavedStatePensionSchema } from "./statePension";
import { validateRecurringFlowDefinition } from "./recurringFlowRules";
import { PropertyIndexHistoryDefinitionSchema } from "./propertyHistory";
import { EmergencyFundPlanSchema } from "./emergencyFund";
import {
  AdoptedDecisionForecastRecordSchema,
  LegacyMortgageDecisionRecordSchema,
  TrackedFinancialDecisionRecordSchema,
} from "./decisionRecords";
import { MortgageScenarioSchema } from "./mortgageScenarios";
import { ForeignExchangeDecisionRecordSchema } from "./foreignExchangeDecision";
import { JobMoveScenarioSchema } from "./jobMoveScenario";
import { PlannerDraftSchema, RetirementStressDraftSchema, HouseholdScenarioSchema, SavingScenarioSchema, FundScenarioSchema } from "./plannerDrafts";
import { TaxPositionDataSchema } from "./taxPosition";
import { ForecastAssumptionSetSchema, SpendingBaselineSchema } from "./forecastInputs";
import { CashFlowDecisionSchema, CommitmentSchema } from "./futureCashFlow";

const householdRoleSchema = z.enum(["owner", "editor", "viewer"]);
export const assetTypeSchema = z.enum([
  "cash",
  "stocks",
  "bonds",
  "reits",
  "crypto",
  "property",
  "mortgage",
  "debt",
]);
export const liquiditySchema = z.enum(["cash", "liquid", "illiquid"]);
const flowFrequencySchema = z.enum(["weekly", "monthly", "quarterly", "yearly"]);
const compensationKindSchema = z.enum([
  "takeHomeIncome",
  "sideIncome",
  "employeePension",
  "employerPension",
]);
export const capitalFlowKindSchema = z.enum([
  "personalSaving",
  "debtPrincipal",
  "external",
]);
const salaryPayFrequencySchema = z.enum([
  "weekly",
  "fortnightly",
  "fourWeekly",
  "monthly",
  "quarterly",
  "annual",
  "irregular",
]);
const salaryAmountKindSchema = z.enum(["annualSalary", "periodPay"]);
export const uuidSchema = z.uuid().max(36);
export const externalIdSchema = z.string().trim().min(1).max(500);
export const revisionSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER)
  .meta({ format: "int64" });
export const positiveVersionSchema = z
  .number()
  .int()
  .min(1)
  .max(2_147_483_647)
  .meta({ format: "int32" });
export const dateSchema = z.iso.date().max(10);
export const annualReturnSchema = z.number()
  .refine((rate) => rate > -1 && rate < 100_000_000)
  .meta({ exclusiveMinimum: -1, exclusiveMaximum: 100_000_000 });
const dateReturnSchema = z.object({
  date: dateSchema,
  rate: annualReturnSchema,
});
const datedMortgageAmountSchema = z.object({
  date: dateSchema,
  amount: z.number().nonnegative().max(9_999_999_999_999_998),
});
const mortgageMonthsSchema = z.number().int().min(1).max(2_147_483_647).meta({ format: "int32" });
export const accountOwnershipSchema = z.array(z.object({
  memberId: externalIdSchema,
  share: z.number().min(0.00000001).max(1),
})).min(1).max(100);
export const householdPersonSchema = z.object({
  statePension: SavedStatePensionSchema.optional(),
  defaultCashAccountId: externalIdSchema.optional(),
  birthMonth: z.string().max(7).regex(/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/).optional(),
  id: externalIdSchema,
  displayName: z.string().trim().min(1).max(200),
});
export const householdCommandResultSchema = z.object({
  householdId: uuidSchema,
  revision: revisionSchema,
});

export const balanceRecordSchema = z.object({
  accountId: externalIdSchema,
  balance: z.number().finite(),
  date: dateSchema,
  recordId: uuidSchema,
});

export const incomeRecordSchema = z.object({
  memberId: externalIdSchema.optional(),
  amount: z.number().nonnegative(),
  currency: CurrencySchema,
  date: dateSchema,
  recordId: uuidSchema,
});

export const capitalFlowRecordSchema = z.object({
  accountId: externalIdSchema,
  amount: z.number().finite(),
  date: dateSchema,
  kind: capitalFlowKindSchema,
  recordId: uuidSchema,
});

const pensionContributionSchema = z.object({
  amount: z.number().nonnegative().optional(),
  arrangement: z.enum([
    "salarySacrifice",
    "netPay",
    "reliefAtSource",
    "none",
    "other",
    "unknown",
  ]),
  basis: z.enum([
    "grossPay",
    "qualifyingEarnings",
    "pensionablePay",
    "unknown",
  ]),
  effectiveEnd: dateSchema.optional(),
  effectiveStart: dateSchema.optional(),
  rate: z.number().min(0).max(1).optional(),
}).superRefine((contribution, context) => {
  if (contribution.amount != null && contribution.rate != null) {
    context.addIssue({
      code: "custom",
      message: "Provide a pension amount or rate, not both",
    });
  }
  if (
    contribution.effectiveStart != null
    && contribution.effectiveEnd != null
    && contribution.effectiveEnd < contribution.effectiveStart
  ) {
    context.addIssue({
      code: "custom",
      message: "Pension effective end precedes its start",
    });
  }
});

const workplacePensionBasisSchema = z.enum([
  "gross-pay",
  "qualifying-earnings",
  "pensionable-pay",
]);
const basisPointsSchema = z.number().int().min(0).max(10_000)
  .meta({ format: "int32" });
const penceSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
  .meta({ format: "int64" });
const employerPensionPolicySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("unknown") }),
  z.object({ amountPence: penceSchema, kind: z.literal("explicit-amount") }),
  z.object({
    basis: workplacePensionBasisSchema,
    kind: z.literal("flat-rate"),
    maximumAmountPence: penceSchema.optional(),
    maximumRateBasisPoints: basisPointsSchema.optional(),
    rateBasisPoints: basisPointsSchema,
    schemeMinimumRateBasisPoints: basisPointsSchema.optional(),
  }),
  z.object({
    basis: workplacePensionBasisSchema,
    kind: z.literal("matching"),
    maximumAmountPence: penceSchema.optional(),
    maximumRateBasisPoints: basisPointsSchema.optional(),
    schemeMinimumRateBasisPoints: basisPointsSchema.optional(),
    tiers: z.array(z.object({
      employeeRateUpToBasisPoints: basisPointsSchema,
      matchRatioBasisPoints: z.number().int().min(0).max(100_000)
        .meta({ format: "int32" }),
    })).min(1).max(100),
  }).superRefine((policy, context) => {
    let previousRate = -1;
    for (const tier of policy.tiers) {
      if (tier.employeeRateUpToBasisPoints <= previousRate) {
        context.addIssue({
          code: "custom",
          message: "Employer pension matching tiers must increase",
        });
      }
      previousRate = tier.employeeRateUpToBasisPoints;
    }
  }),
]);

const salaryRecordSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({
    fileName: z.string().trim().min(1).max(500),
    fingerprint: z.string().trim().min(1).max(500),
    kind: z.literal("file"),
    row: z.number().int().min(1).max(10_000_000)
      .meta({ format: "int32" }),
  }),
]);

export const hmrcTaxYearSchema = z.string().regex(/^\d{4}-\d{2}$/).max(7);
export const hmrcPayeReferenceSchema = z.string().trim().min(1).max(64);
export const hmrcSourceSchema = z.discriminatedUnion("api", [
  z.object({
    api: z.literal("individual-income"),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/).max(64),
    importedAt: z.iso.datetime().max(35),
    objectPath: z.string().trim().min(1).max(2_000),
    version: z.literal("1.2"),
  }),
  z.object({
    api: z.literal("individual-tax"),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/).max(64),
    importedAt: z.iso.datetime().max(35),
    objectPath: z.string().trim().min(1).max(2_000),
    version: z.literal("1.1"),
  }),
]);
export const hmrcObservationSchema = z.object({
  acceptedAt: z.iso.datetime().max(35),
  correctsId: externalIdSchema.optional(),
  id: externalIdSchema,
  memberId: externalIdSchema,
  observedIncomeTax: z.number().nonnegative().optional(),
  observedTaxablePay: z.number().nonnegative().optional(),
  payeReference: hmrcPayeReferenceSchema,
  sources: z.array(hmrcSourceSchema).min(1).max(10),
  taxYear: hmrcTaxYearSchema,
});
export const hmrcLabelSchema = z.object({
  correctsId: externalIdSchema.optional(),
  id: externalIdSchema,
  label: z.string().trim().min(1).max(120),
  memberId: externalIdSchema,
  payeReference: hmrcPayeReferenceSchema,
  recordedAt: z.iso.datetime().max(35),
  source: z.literal("manual"),
  taxYear: hmrcTaxYearSchema,
});

export const householdSettingsSchema = z.object({
  baseCurrency: CurrencySchema,
  expectedAnnualInflation: z.number().min(-0.999_999_999_999),
  targetIsReal: z.boolean(),
  targetNetWorth: z.number().min(0.000_000_01).nullable(),
  valuationMaxAgeDays: z
    .number()
    .int()
    .nonnegative()
    .max(36_500)
    .meta({ format: "int32" }),
  version: revisionSchema,
  withdrawalRate: z.number().min(0.000_000_000_001).max(1),
});

export const transferSchema = z.object({
  amount: z.number().min(0.000_000_01),
  conversionProvider: z.string().trim().min(1).max(200).nullable(),
  currency: CurrencySchema,
  date: dateSchema,
  feeAmount: z.number().nonnegative(),
  fromAccountId: externalIdSchema.nullable(),
  flowId: externalIdSchema.nullable().optional(),
  receivedAmount: z.number().min(0.000_000_01).nullable(),
  receivedCurrency: CurrencySchema.nullable(),
  toAccountId: externalIdSchema.nullable(),
  transferId: externalIdSchema,
});

export const recurringFlowConversionSchema = z.object({
  fee: z.object({
    amount: z.number().nonnegative(),
    currency: CurrencySchema,
  }).optional(),
  provider: z.string().trim().min(1).max(200),
  received: z.object({
    amount: z.number().min(0.000_000_01),
    currency: CurrencySchema,
  }),
});

export const recurringFlowDefinitionBaseSchema = z.object({
  amount: z.number().min(0.000_000_01).optional(),
  compensationKind: compensationKindSchema.optional(),
  conversion: recurringFlowConversionSchema.optional(),
  currency: CurrencySchema,
  endDate: dateSchema.optional(),
  formula: z.object({
    floor: z.number().nonnegative(),
    kind: z.literal("minimumPayment"),
    percentOfBalance: z.number().min(0.000_000_000_001).max(0.999_999_999_999),
  }).optional(),
  frequency: flowFrequencySchema,
  fromAccountId: externalIdSchema.optional(),
  grossAmount: z.number().min(0.000_000_01).optional(),
  name: z.string().trim().min(1).max(200),
  startDate: dateSchema,
  toAccountId: externalIdSchema.optional(),
});

export const recurringFlowDefinitionSchema = recurringFlowDefinitionBaseSchema
  .superRefine(validateRecurringFlowDefinition);

export const recurringFlowSchema = recurringFlowDefinitionSchema.extend({
  flowId: externalIdSchema,
  version: positiveVersionSchema,
});

export const householdListSchema = z.object({
  households: z.array(z.object({
    householdId: uuidSchema,
    name: z.string().max(120),
    revision: revisionSchema,
    role: householdRoleSchema,
  })).max(100),
});
export const revisionResultSchema = z.object({ revision: revisionSchema });

// The Worker supplies OpenAPI component names. Browser consumers only need Zod.
export function createHouseholdContract(
  named: <T extends z.ZodType>(name: string, schema: T) => T = (_, schema) => schema,
) {
  const mortgageTermsSchema = named("MortgageTerms", z.object({
    firstPaymentDate: dateSchema,
    remainingTermMonths: mortgageMonthsSchema,
    overpaymentAllowance: z.object({
      amount: datedMortgageAmountSchema.shape.amount,
      chargeRate: z.number().min(0).max(1),
    }).optional(),
    fees: z.array(datedMortgageAmountSchema).max(1_200),
    overpayments: z.array(datedMortgageAmountSchema).max(1_200),
    recordedPayments: z.array(datedMortgageAmountSchema).max(1_200).optional(),
    termChanges: z.array(z.object({ date: dateSchema, remainingTermMonths: mortgageMonthsSchema })).max(1_200),
  }));
  const accountSchema = z.object({
    accountId: externalIdSchema,
    assetType: assetTypeSchema,
    closedOn: dateSchema.nullable(),
    currency: CurrencySchema,
    expectedAnnualReturn: annualReturnSchema.optional(),
    expectedReturnChanges: z.array(dateReturnSchema).max(100_000).optional(),
    linkedAccountId: externalIdSchema.nullable().optional(),
    taxWrapper: AccountWrapperSchema.nullish(),
    propertyProfile: PropertyProfileSchema.nullish(),
    liquidity: liquiditySchema,
    mortgageTerms: mortgageTermsSchema.optional(),
    name: z.string().max(200),
    openedOn: dateSchema,
    ownership: accountOwnershipSchema.optional(),
    provider: z.string().max(200),
    version: positiveVersionSchema,
  });

  const salaryHistoryRecordSchema = named("SalaryHistoryRecord", z.object({
    acceptedAt: z.iso.datetime().max(35),
    amountKind: salaryAmountKindSchema,
    baseSalary: z.number().nonnegative().optional(),
    correctsId: z.string().trim().min(1).max(500).optional(),
    currency: CurrencySchema,
    effectiveEnd: dateSchema.optional(),
    effectiveStart: dateSchema,
    employeePension: pensionContributionSchema.optional(),
    employer: z.string().trim().min(1).max(500),
    employerPension: pensionContributionSchema.optional(),
    employerPensionPolicy: employerPensionPolicySchema.optional(),
    employmentId: z.string().trim().min(1).max(500),
    grossPay: z.number().min(0.000_000_01).optional(),
    id: z.string().trim().min(1).max(500),
    isCompanyDirector: z.boolean().optional(),
    jurisdiction: z.string().trim().min(1).max(200),
    nationalInsuranceCategory: z.string().trim().min(1).max(100).optional(),
    observedEmployeeNationalInsurance: z.number().nonnegative().optional(),
    observedIncomeTax: z.number().nonnegative().optional(),
    otherDeductions: z.number().nonnegative().optional(),
    otherTaxableIncome: z.number().nonnegative().optional(),
    payFrequency: salaryPayFrequencySchema,
    pensionablePay: z.number().nonnegative().optional(),
    person: z.string().trim().min(1).max(500),
    source: salaryRecordSourceSchema,
    takeHomePay: z.number().nonnegative().optional(),
    taxCode: z.string().trim().min(1).max(100).optional(),
    taxablePay: z.number().nonnegative().optional(),
    variablePay: z.number().nonnegative().optional(),
    workFraction: z.number().min(0.000_000_01).max(1).optional(),
  }).superRefine((record, context) => {
    if (record.grossPay == null && record.takeHomePay == null) {
      context.addIssue({
        code: "custom",
        message: "Provide gross pay or take-home pay",
      });
    }
    if (record.effectiveEnd != null && record.effectiveEnd < record.effectiveStart) {
      context.addIssue({
        code: "custom",
        message: "Salary effective end precedes its start",
      });
    }
    if (record.correctsId === record.id) {
      context.addIssue({
        code: "custom",
        message: "A salary record cannot correct itself",
      });
    }
  }));

  const futureCashFlowSchema = named("FutureCashFlow", z.discriminatedUnion("kind", [CommitmentSchema, CashFlowDecisionSchema]));
  const planningCaseSchema = named("PlanningCase", z.object(PlanningCaseSchema.shape));
  const reservePlanSchema = named("EmergencyFundPlan", z.object(EmergencyFundPlanSchema.shape));
  const forecastSetsSchema = z.array(named("ForecastAssumptionSet", z.object(ForecastAssumptionSetSchema.shape))).max(2000);
  const savedDecisionSchema = named("FinancialDecisionRecord", z.discriminatedUnion("kind", [
    TrackedFinancialDecisionRecordSchema,
    AdoptedDecisionForecastRecordSchema,
    LegacyMortgageDecisionRecordSchema,
  ]));
  const decisionLedgerSchema = z.object({
    decisionRecords: z.array(savedDecisionSchema).max(4000),
    mortgageScenarios: z.array(named("MortgageScenario", z.object(MortgageScenarioSchema.shape))).max(4000),
  });
  const fxRecordsSchema = z.array(named("ForeignExchangeDecision", z.object(ForeignExchangeDecisionRecordSchema.shape))).max(4000);
  const jobMoveScenariosSchema = z.array(JobMoveScenarioSchema).max(4000);
  const growthDraftSchema = named("GrowthDraft", z.object(PlannerDraftSchema.shape));
  const savingScenariosSchema = named("SavingScenarios", z.array(SavingScenarioSchema).max(100));
  const fundScenariosSchema = named("FundScenarios", z.array(FundScenarioSchema).max(100));
  const householdScenariosSchema = named("HouseholdScenarios", z.array(HouseholdScenarioSchema).max(100));
  const retirementDraftSchema = named("RetirementDraft", z.object(RetirementStressDraftSchema.shape));
  const propertyHistoriesSchema = z.array(PropertyIndexHistoryDefinitionSchema).max(4000);
  const taxPositionSchema = named("TaxPosition", z.object(TaxPositionDataSchema.shape));
  const cashFlowPlanningSchema = z.object({
    futureCashFlows: z.array(futureCashFlowSchema).max(100_000),
    planningCases: z.array(planningCaseSchema).max(100_000),
  });
  const optionalPlanningFields = {
    taxPosition: taxPositionSchema.optional(),
    growthDraft: growthDraftSchema.optional(),
    retirementDraft: retirementDraftSchema.optional(),
    householdScenarios: householdScenariosSchema.optional(),
    savingScenarios: savingScenariosSchema.optional(),
    fundScenarios: fundScenariosSchema.optional(),
    propertyIndexHistories: propertyHistoriesSchema.optional(),
  };
  const householdPlanningSchema = cashFlowPlanningSchema.extend({
    ...decisionLedgerSchema.shape,
    emergencyFundPlans: z.array(reservePlanSchema).max(100_000),
    forecastAssumptionSets: forecastSetsSchema,
    spendingBaselines: z.array(SpendingBaselineSchema).max(100_000),
    foreignExchangeDecisions: fxRecordsSchema,
    jobMoveScenarios: jobMoveScenariosSchema,
    ...optionalPlanningFields,
    revision: revisionSchema,
  });
  const savePlanningSchema = z.object({
    expectedRevision: revisionSchema,
    cashFlowPlanning: cashFlowPlanningSchema.optional(),
    decisionLedger: decisionLedgerSchema.optional(),
    reserveVersions: z.array(reservePlanSchema).min(1).max(2000).optional(),
    forecastAssumptionSets: forecastSetsSchema.optional(),
    spendingBaseline: SpendingBaselineSchema.optional(),
    foreignExchangeDecisions: fxRecordsSchema.optional(),
    jobMoveScenarios: jobMoveScenariosSchema.optional(),
    ...optionalPlanningFields,
  });

  const sectionMetadata = { revision: revisionSchema, role: householdRoleSchema };
  const householdProjectionSchema = z.object({
    positions: z.object({ revision: revisionSchema, positions: z.array(PositionSchema).max(1000) }).optional(),
    accounts: named("HouseholdAccountsResponse", z.object({
      accounts: z.array(accountSchema).max(10_000),
      members: z.array(householdPersonSchema).max(10_000).optional(),
      relationships: z.array(HouseholdRelationshipSchema).max(10_000).optional(),
      ...sectionMetadata,
    })),
    balances: named("HouseholdBalancesResponse", z.object({
      balances: z.array(balanceRecordSchema).max(100_000),
      ...sectionMetadata,
    })),
    capitalFlows: named("HouseholdCapitalFlowHistoryResponse", z.object({
      flows: z.array(capitalFlowRecordSchema).max(100_000),
      ...sectionMetadata,
    })),
    hmrc: named("HouseholdHmrcEmploymentResponse", z.object({
      labels: z.array(hmrcLabelSchema).max(100_000),
      observations: z.array(hmrcObservationSchema).max(100_000),
      ...sectionMetadata,
    })),
    income: named("HouseholdIncomeHistoryResponse", z.object({
      income: z.array(incomeRecordSchema).max(10_000),
      ...sectionMetadata,
    })),
    planning: named("HouseholdPlanningResponse", householdPlanningSchema),
    recurringFlows: named("HouseholdRecurringFlowsResponse", z.object({
      recurringFlows: z.array(recurringFlowSchema).max(10_000),
      ...sectionMetadata,
    })),
    salary: named("HouseholdSalaryHistoryResponse", z.object({
      records: z.array(salaryHistoryRecordSchema).max(100_000),
      ...sectionMetadata,
    })),
    settings: named("HouseholdSettingsResponse", z.object({
      ...sectionMetadata,
      settings: householdSettingsSchema,
    })),
    transfers: named("HouseholdTransfersResponse", z.object({
      ...sectionMetadata,
      transfers: z.array(transferSchema).max(100_000),
    })),
    revision: revisionSchema,
  }).superRefine(({ revision, ...sections }, context) => {
    for (const [section, data] of Object.entries(sections)) {
      if (data && data.revision !== revision) {
        context.addIssue({
          code: "custom",
          path: [section, "revision"],
          message: "Household sections must have the same revision",
        });
      }
    }
  });

  return {
    accountSchema,
    householdPlanningSchema,
    householdProjectionSchema,
    mortgageTermsSchema,
    salaryHistoryRecordSchema,
    savePlanningSchema,
  };
}

export type HouseholdProjection = z.infer<ReturnType<typeof createHouseholdContract>["householdProjectionSchema"]>;
