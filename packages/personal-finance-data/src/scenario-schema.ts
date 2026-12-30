import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { financialAccount, financialEntity, planRecord, propertyPeriodColumns } from "./project-schema";

const planColumns = () => ({ householdId: uuid().notNull(), planId: uuid().notNull() });
const decimal = () => numeric({ mode: "number" });
const pence = () => bigint({ mode: "number" });
const stamp = () => timestamp({ withTimezone: true });

export const jobMoveScenarioPlan = pgTable(
  "job_move_scenario_plan",
  {
    ...planColumns(),
    name: text().notNull(),
    employmentStatus: text().notNull(),
    employer: text(),
    payFrequency: text().notNull(),
    currency: text().notNull(),
    jurisdiction: text().notNull(),
    employeePensionMethod: text().notNull(),
    employeePensionBasis: text(),
    employerPensionBasis: text(),
    variablePayPensionTreatment: text(),
    createdAt: stamp().notNull(),
    updatedAt: stamp().notNull(),
    transitionDate: date().notNull(),
    roleStartDate: date(),
    householdMemberId: uuid(),
    destinationAccountId: uuid(),
    pensionAccountId: uuid(),
    baseGrossPay: decimal().notNull(),
    variableGrossPay: decimal().notNull(),
    employeePensionRate: decimal().notNull(),
    employerPensionRate: decimal().notNull(),
    annualPensionablePay: decimal(),
    annualEmployeePensionOverride: decimal(),
    annualEmployerPensionOverride: decimal(),
    annualEmployerNationalInsuranceSaving: decimal(),
    annualEmployerNationalInsuranceSavingContribution: decimal(),
    annualTakeHomeOverride: decimal(),
    annualSpendingOverride: decimal(),
  },
  (t) => [
    primaryKey({ name: "job_move_scenario_plan_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "job_move_scenario_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "job_move_scenario_plan_householdMemberId_fk",
      columns: [t.householdId, t.householdMemberId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "job_move_scenario_plan_destinationAccountId_fk",
      columns: [t.householdId, t.destinationAccountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "job_move_scenario_plan_pensionAccountId_fk",
      columns: [t.householdId, t.pensionAccountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const jobMoveConsultancyComparison = pgTable(
  "job_move_consultancy_comparison",
  {
    ...planColumns(),
    salariedRole: text().notNull(),
    salariedWeeksOff: decimal().notNull(),
    contractorWeeksOff: decimal(),
    workingDaysPerWeek: decimal().notNull(),
    dayRate: decimal().notNull(),
    annualCosts: decimal().notNull(),
    directorSalary: decimal().notNull(),
    companyPension: decimal(),
  },
  (t) => [
    primaryKey({ name: "job_move_consultancy_comparison_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "job_move_consultancy_comparison_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [jobMoveScenarioPlan.householdId, jobMoveScenarioPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const jobMoveCurrentRole = pgTable(
  "job_move_current_role",
  {
    ...planColumns(),
    employer: text().notNull(),
    currency: text().notNull(),
    jurisdiction: text().notNull(),
    activeFrom: date().notNull(),
    activeTo: date().notNull(),
    annualTakeHomePay: decimal().notNull(),
    baseGrossPay: decimal(),
    variableGrossPay: decimal(),
    annualEmployeePensionContribution: decimal().notNull(),
    annualEmployerPensionContribution: decimal().notNull(),
  },
  (t) => [
    primaryKey({ name: "job_move_current_role_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "job_move_current_role_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [jobMoveScenarioPlan.householdId, jobMoveScenarioPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const jobMoveFlowLink = pgTable(
  "job_move_flow_link",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    kind: text().notNull(),
    flowId: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "job_move_flow_link_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "job_move_flow_link_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [jobMoveScenarioPlan.householdId, jobMoveScenarioPlan.planId],
    }).onDelete("cascade"),
    check("job_move_flow_kind_check", sql`${t.kind} in ('recurring', 'future')`),
  ],
);

export const jobMovePensionPolicy = pgTable(
  "job_move_pension_policy",
  {
    ...planColumns(),
    kind: text().notNull(),
    basis: text(),
    amountPence: pence(),
    maximumAmountPence: pence(),
    rateBasisPoints: integer(),
    schemeMinimumRateBasisPoints: integer(),
    maximumRateBasisPoints: integer(),
  },
  (t) => [
    primaryKey({ name: "job_move_pension_policy_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "job_move_pension_policy_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [jobMoveScenarioPlan.householdId, jobMoveScenarioPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const jobMovePensionTier = pgTable(
  "job_move_pension_tier",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    employeeRateUpToBasisPoints: integer().notNull(),
    matchRatioBasisPoints: integer().notNull(),
  },
  (t) => [
    primaryKey({ name: "job_move_pension_tier_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "job_move_pension_tier_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [jobMovePensionPolicy.householdId, jobMovePensionPolicy.planId],
    }).onDelete("cascade"),
  ],
);

export const taxPositionPlan = pgTable(
  "tax_position_plan",
  {
    ...planColumns(),
    taxYear: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "tax_position_plan_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "tax_position_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
  ],
);

export const taxProfilePlan = pgTable(
  "tax_profile_plan",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    memberId: uuid().notNull(),
    jurisdiction: text().notNull(),
    residence: text().notNull(),
    nationalInsuranceCategory: text().notNull(),
    hasTaxableBenefits: boolean().notNull(),
    isCompanyDirector: boolean().notNull(),
    flexiblyAccessedPension: boolean().notNull(),
    evidenceKind: text().notNull(),
    evidenceTiming: text(),
    evidenceSourceRecordId: text().notNull(),
    evidenceDetail: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "tax_profile_plan_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "tax_profile_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [taxPositionPlan.householdId, taxPositionPlan.planId],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_profile_plan_memberId_fk",
      columns: [t.householdId, t.memberId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
  ],
);

export const taxIncomePlan = pgTable(
  "tax_income_plan",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    memberId: uuid().notNull(),
    accountId: uuid(),
    id: text().notNull(),
    employmentId: text(),
    kind: text().notNull(),
    correctsId: text(),
    date: date().notNull(),
    amountPence: pence().notNull(),
    evidenceKind: text().notNull(),
    evidenceTiming: text(),
    evidenceSourceRecordId: text().notNull(),
    evidenceDetail: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "tax_income_plan_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "tax_income_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [taxPositionPlan.householdId, taxPositionPlan.planId],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_income_plan_memberId_fk",
      columns: [t.householdId, t.memberId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_income_plan_accountId_fk",
      columns: [t.householdId, t.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const taxDisposalPlan = pgTable(
  "tax_disposal_plan",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    memberId: uuid().notNull(),
    accountId: uuid().notNull(),
    id: text().notNull(),
    correctsId: text(),
    date: date().notNull(),
    proceedsPence: pence().notNull(),
    allowableCostPence: pence().notNull(),
    lossesAppliedPence: pence().notNull(),
    claimsRelief: boolean().notNull(),
    evidenceKind: text().notNull(),
    evidenceTiming: text(),
    evidenceSourceRecordId: text().notNull(),
    evidenceDetail: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "tax_disposal_plan_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "tax_disposal_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [taxPositionPlan.householdId, taxPositionPlan.planId],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_disposal_plan_memberId_fk",
      columns: [t.householdId, t.memberId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_disposal_plan_accountId_fk",
      columns: [t.householdId, t.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const taxContributionPlan = pgTable(
  "tax_contribution_plan",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    memberId: uuid().notNull(),
    accountId: uuid().notNull(),
    id: text().notNull(),
    kind: text().notNull(),
    pensionMethod: text(),
    correctsId: text(),
    date: date().notNull(),
    amountPence: pence().notNull(),
    employerContribution: boolean(),
    evidenceKind: text().notNull(),
    evidenceTiming: text(),
    evidenceSourceRecordId: text().notNull(),
    evidenceDetail: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "tax_contribution_plan_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "tax_contribution_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [taxPositionPlan.householdId, taxPositionPlan.planId],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_contribution_plan_memberId_fk",
      columns: [t.householdId, t.memberId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "tax_contribution_plan_accountId_fk",
      columns: [t.householdId, t.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const taxUnsupportedCase = pgTable(
  "tax_unsupported_case",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    code: text().notNull(),
    detail: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "tax_unsupported_case_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "tax_unsupported_case_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [taxPositionPlan.householdId, taxPositionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const fxDecisionPlan = pgTable(
  "fx_decision_plan",
  {
    ...planColumns(),
    selectedScenarioId: text().notNull(),
    rationale: text().notNull(),
    sourceCurrency: text().notNull(),
    targetCurrency: text().notNull(),
    savedAt: stamp().notNull(),
    comparedAt: stamp().notNull(),
    amount: decimal().notNull(),
    expectedNetProceeds: decimal().notNull(),
    futureRate: decimal().notNull(),
    stressRate: decimal().notNull(),
    stagedNowPercentage: decimal().notNull(),
  },
  (t) => [
    primaryKey({ name: "fx_decision_plan_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "fx_decision_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
  ],
);

export const fxDecisionRate = pgTable(
  "fx_decision_rate",
  {
    ...planColumns(),
    kind: text().notNull(),
    provider: text().notNull(),
    label: text().notNull(),
    url: text().notNull(),
    observedAt: stamp().notNull(),
    rate: decimal().notNull(),
    fixedFee: decimal(),
    percentageFee: decimal(),
  },
  (t) => [
    primaryKey({ name: "fx_decision_rate_pk", columns: [t.householdId, t.planId, t.kind] }),
    foreignKey({
      name: "fx_decision_rate_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [fxDecisionPlan.householdId, fxDecisionPlan.planId],
    }).onDelete("cascade"),
    check("fx_decision_rate_kind_check", sql`${t.kind} in ('reference', 'quote')`),
  ],
);

export const fxDecisionReconciliation = pgTable(
  "fx_decision_reconciliation",
  {
    ...planColumns(),
    completedAt: stamp().notNull(),
    sourceAmount: decimal().notNull(),
    targetAmount: decimal().notNull(),
    sourceFees: decimal().notNull(),
    note: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "fx_decision_reconciliation_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "fx_decision_reconciliation_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [fxDecisionPlan.householdId, fxDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const growthDraftPlan = pgTable(
  "growth_draft_plan",
  {
    ...planColumns(),
    draftId: text().notNull(),
    name: text().notNull(),
    startDate: text().notNull(),
    horizonMonths: decimal().notNull(),
    principal: decimal().notNull(),
    contributionTiming: text().notNull(),
    annualReturn: decimal().notNull(),
    returnConvention: text().notNull(),
    compoundingPeriods: decimal(),
    returnType: text().notNull(),
    annualFeeRate: decimal().notNull(),
    wrapper: text().notNull(),
    taxableGrowthTaxRate: decimal().notNull(),
    futureInflationRate: decimal().notNull(),
    stressReturnDelta: decimal().notNull(),
    stressInflationDelta: decimal().notNull(),
  },
  (t) => [
    primaryKey({ name: "growth_draft_plan_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "growth_draft_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
  ],
);

export const growthDraftAccount = pgTable(
  "growth_draft_account",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    accountId: uuid().notNull(),
  },
  (t) => [
    primaryKey({ name: "growth_draft_account_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "growth_draft_account_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [growthDraftPlan.householdId, growthDraftPlan.planId],
    }).onDelete("cascade"),
    foreignKey({
      name: "growth_draft_financial_account_fk",
      columns: [t.householdId, t.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const growthDraftFlow = pgTable(
  "growth_draft_flow",
  {
    ...planColumns(),
    role: text({ enum: ["recurring", "one-off"] }).notNull(),
    id: text().notNull(),
    label: text().notNull(),
    kind: text().notNull(),
    amount: decimal().notNull(),
    startDate: text().notNull(),
    frequency: text().notNull(),
    endDate: text(),
    source: text(),
    dedupeKey: text(),
  },
  (t) => [
    primaryKey({ name: "growth_draft_flow_pk", columns: [t.householdId, t.planId, t.role] }),
    foreignKey({
      name: "growth_draft_flow_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [growthDraftPlan.householdId, growthDraftPlan.planId],
    }).onDelete("cascade"),
  ],
);

const riskColumns = () => ({ riskStocks: integer(), riskCash: integer(), riskCashRate: decimal() });
const validMix = (name: string, t: {riskStocks: unknown; riskCash: unknown; riskCashRate: unknown}) =>
  check(name, sql`(num_nonnulls(${t.riskStocks},${t.riskCash},${t.riskCashRate}) = 0 or
    (num_nonnulls(${t.riskStocks},${t.riskCash},${t.riskCashRate}) = 3 and ${t.riskStocks} >= 0 and ${t.riskCash} >= 0 and ${t.riskStocks} + ${t.riskCash} <= 100 and ${t.riskCashRate} between -10 and 100))`);

export const retirementDraftPlan = pgTable(
  "retirement_draft_plan",
  {
    ...planColumns(),
    currency: text(),
    startDate: date().notNull(),
    plannedRetirementDate: date().notNull(),
    annualSpending: decimal().notNull(),
    annualNetEmploymentIncome: decimal().notNull(),
    delayedIncomeAnnual: decimal().notNull(),
    delayedIncomeStartDate: date().notNull(),
    pensionAccessDate: date().notNull(),
    pensionAccessOverride: date(),
    taxableWithdrawalTaxRate: decimal().notNull(),
    pensionWithdrawalTaxRate: decimal().notNull(),
    annualEmployeePensionContribution: decimal().notNull(),
    annualEmployerPensionContribution: decimal().notNull(),
    lowerIncomeRate: decimal().notNull(),
    housingStrategy: text().notNull(),
    housingPropertyId: uuid(),
    housingReleaseDate: date().notNull(),
    housingReleaseTax: decimal().notNull(),
    housingReleaseFees: decimal().notNull(),
    housingRetainedValue: decimal().notNull(),
  },
  (t) => [
    primaryKey({ name: "retirement_draft_plan_pk", columns: [t.householdId, t.planId] }),
    check("retirement_draft_currency_check", sql`${t.currency} in ('GBP', 'USD', 'EUR')`),
    check("retirement_draft_property_currency_check", sql`${t.housingPropertyId} is null or ${t.currency} is not null`),
    // Migration 0052 defers this check so a household deletion can remove both sides.
    foreignKey({
      name: "retirement_draft_property_fk",
      columns: [t.householdId, t.housingPropertyId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }),
    foreignKey({
      name: "retirement_draft_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
  ],
);

export const retirementExploration = pgTable("retirement_exploration", {
  ...planColumns(), ...riskColumns(),
  jobId: text(), age: integer(), endAge: integer(), until: date(),
  initialFall: decimal(), retirementFall: decimal(), includePension: boolean(),
  mode: text(), control: boolean(), trials: integer(), seed: bigint({mode:"number"}), cut: integer(),
  gridAnnual: integer(), gridInterval: integer(), gridTrials: integer(), gridSeed: bigint({mode:"number"}),
  lean: integer(), fat: integer(), barista: integer(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId]}),
  foreignKey({name:"exploration_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[retirementDraftPlan.householdId,retirementDraftPlan.planId]}).onDelete("cascade"),
  validMix("retirement_risk_mix", t),
]);

export const retirementAccess = pgTable("retirement_exploration_access", {
  ...planColumns(), accountId: uuid().notNull(), date: date().notNull(), ordinal: integer().notNull(),
}, t => [
  primaryKey({name:"retirement_access_pk",columns:[t.householdId,t.planId,t.accountId]}),
  foreignKey({name:"access_exploration_fk",columns:[t.householdId,t.planId],foreignColumns:[retirementExploration.householdId,retirementExploration.planId]}).onDelete("cascade"),
  foreignKey({name:"access_account_fk",columns:[t.householdId,t.accountId],foreignColumns:[financialAccount.householdId,financialAccount.id]}),
]);

export const retirementDraftAssumptions = pgTable(
  "retirement_draft_assumptions",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    name: text().notNull(),
    annualReturn: decimal().notNull(),
    annualInflation: decimal().notNull(),
    annualSpendingChange: decimal().notNull(),
    annualFeeRate: decimal().notNull(),
    longevityYears: decimal().notNull(),
    earlyReturnShock: decimal().notNull(),
    earlyReturnShockYears: decimal().notNull(),
  },
  (t) => [
    primaryKey({ name: "retirement_draft_assumptions_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "retirement_draft_assumptions_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [retirementDraftPlan.householdId, retirementDraftPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const propertyHistoryPlan = pgTable(
  "property_history_plan",
  {
    ...planColumns(),
    accountId: uuid().notNull(),
    datasetVersion: text().notNull(),
    anchorValuationId: text().notNull(),
    selectedValuationId: text(),
    assessedAt: date().notNull(),
    staleAfterDays: integer().notNull(),
    rangePercent: decimal().notNull(),
    rangeRule: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "property_history_plan_pk", columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "property_history_plan_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "property_history_plan_account_fk",
      columns: [t.householdId, t.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const propertyHistoryTarget = pgTable(
  "property_history_target",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    date: date().notNull(),
  },
  (t) => [
    primaryKey({ name: "property_history_target_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "property_history_target_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [propertyHistoryPlan.householdId, propertyHistoryPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const propertyHistorySeries = pgTable(
  "property_history_series",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    geographyCode: text().notNull(),
    propertyType: text().notNull(),
    geographyMatch: text().notNull(),
    propertyTypeMatch: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "property_history_series_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "property_history_series_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [propertyHistoryPlan.householdId, propertyHistoryPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const propertyHistoryValuation = pgTable(
  "property_history_valuation",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    date: date().notNull(),
    value: decimal().notNull(),
    kind: text().notNull(),
    sourceKind: text().notNull(),
    sourceName: text().notNull(),
    sourceDate: date().notNull(),
    sourceDateKind: text().notNull(),
    geographyName: text().notNull(),
    geographyCode: text(),
    geographyPrecision: text().notNull(),
    dataStatus: text().notNull(),
    revisionNote: text(),
    uncertaintyExplanation: text(),
    lower: decimal(),
    upper: decimal(),
    rangeRule: text(),
    explanation: text().notNull(),
    assessedAt: date().notNull(),
    staleAfterDays: integer().notNull(),
  },
  (t) => [
    primaryKey({ name: "property_history_valuation_pk", columns: [t.householdId, t.planId, t.ordinal] }),
    foreignKey({
      name: "property_history_valuation_parent_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [propertyHistoryPlan.householdId, propertyHistoryPlan.planId],
    }).onDelete("cascade"),
    check(
      "property_history_uncertainty_check",
      sql`(${t.uncertaintyExplanation} is not null and num_nonnulls(${t.lower}, ${t.upper}, ${t.rangeRule}) = 0) or (${t.uncertaintyExplanation} is null and num_nonnulls(${t.lower}, ${t.upper}, ${t.rangeRule}) = 3)`,
    ),
  ],
);

export const householdScenarioPlan = pgTable("household_scenario_plan", {
  ...planColumns(),
  scopePersonId: uuid(),
  ...riskColumns(),
  compareId: text(),
  savingReserve: decimal(),
  savingTransfers: boolean(),
  monthlyBudget: decimal(),
  essentialMonthly: decimal(),
  reserveMonths: integer(),
  minimumSuccess: integer(),
  validationTrials: integer(),
  allocationCost: decimal(),
  allocationSource: uuid(),
  name: text().notNull(),
  currency: text().notNull(),
  annualSpending: decimal().notNull(),
  endDate: date().notNull(),
}, (t) => [
  primaryKey({ columns:[t.householdId,t.planId] }),
  foreignKey({name:"household_scenario_version_fk",columns:[t.householdId,t.planId],foreignColumns:[planRecord.householdId,planRecord.id]}).onDelete("cascade"),
  foreignKey({name:"scenario_scope_fk",columns:[t.householdId,t.scopePersonId],foreignColumns:[financialEntity.householdId,financialEntity.id]}),
  validMix("scenario_risk_mix", t),
  check("scenario_saving_settings",sql`num_nonnulls(${t.savingReserve},${t.savingTransfers}) in (0,2) and ${t.savingReserve} >= 0`),
  check("scenario_validation_trials", sql`${t.validationTrials} between 1000 and 10000`),
  check("scenario_optimiser_settings", sql`
    num_nonnulls(${t.monthlyBudget}, ${t.essentialMonthly}, ${t.reserveMonths}, ${t.minimumSuccess}) in (0, 4)
    and ${t.monthlyBudget} between 0 and 1000000000 and ${t.essentialMonthly} between 0 and 1000000000
    and ${t.reserveMonths} between 0 and 36 and ${t.minimumSuccess} between 1 and 100`),
  foreignKey({name:"allocation_source_fk",columns:[t.householdId,t.allocationSource],foreignColumns:[financialAccount.householdId,financialAccount.id]}),
  check("household_scenario_budget",sql`${t.annualSpending} > 0`),
]);

export const householdScenarioMember = pgTable("household_scenario_member", {
  ...planColumns(),
  personId: uuid().notNull(),
  ordinal: integer().notNull(),
  stopDate: date().notNull(),
  monthlyTakeHome: decimal().notNull(),
  monthlyPension: decimal().notNull(),
  pensionAccountId: uuid(),
  accessDate: date(),
  sippAccountId: uuid(),
  transferAmount: decimal(),
  intervalMonths: integer(),
  transferFee: decimal(),
  cashMonth: boolean(),
  workplaceFee: decimal(),
  sippFee: decimal(),
  monthlyLaterIncome: decimal().notNull(),
  laterIncomeDate: date(),
}, (t) => [
  primaryKey({columns:[t.householdId,t.planId,t.personId]}),
  foreignKey({name:"household_scenario_member_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[householdScenarioPlan.householdId,householdScenarioPlan.planId]}).onDelete("cascade"),
  foreignKey({name:"household_scenario_member_person_fk",columns:[t.householdId,t.personId],foreignColumns:[financialEntity.householdId,financialEntity.id]}).onDelete("cascade"),
  foreignKey({name:"household_scenario_member_pension_fk",columns:[t.householdId,t.pensionAccountId],foreignColumns:[financialAccount.householdId,financialAccount.id]}).onDelete("cascade"),
  foreignKey({name:"scenario_sipp_fk",columns:[t.householdId,t.sippAccountId],foreignColumns:[financialAccount.householdId,financialAccount.id]}),
  check("scenario_sipp_settings",sql`
    num_nonnulls(${t.sippAccountId}, ${t.transferAmount}, ${t.intervalMonths}, ${t.transferFee}, ${t.cashMonth}, ${t.workplaceFee}, ${t.sippFee}) in (0,7)
    and (${t.sippAccountId} is null or (${t.pensionAccountId} is not null and ${t.sippAccountId} <> ${t.pensionAccountId}))
    and ${t.intervalMonths} between 1 and 60 and ${t.transferFee} >= 0 and (${t.transferAmount} = 0 or ${t.transferAmount} > ${t.transferFee})
    and ${t.workplaceFee} between 0 and 10 and ${t.sippFee} between 0 and 10`),
  check("household_scenario_nonnegative_pay",sql`${t.monthlyTakeHome} >= 0 AND ${t.monthlyPension} >= 0 AND ${t.monthlyLaterIncome} >= 0`),
]);

export const scenarioAllocation = pgTable("household_scenario_allocation", {
  ...planColumns(), accountId: uuid().notNull(), amount: decimal().notNull(), ordinal: integer().notNull(),
}, t => [
  primaryKey({name:"scenario_allocation_pk",columns:[t.householdId,t.planId,t.accountId]}),
  foreignKey({name:"allocation_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[householdScenarioPlan.householdId,householdScenarioPlan.planId]}).onDelete("cascade"),
  foreignKey({name:"allocation_account_fk",columns:[t.householdId,t.accountId],foreignColumns:[financialAccount.householdId,financialAccount.id]}),
]);

export const scenarioSaving = pgTable("household_scenario_saving", {
  ...planColumns(), accountId: uuid().notNull(), amount: decimal().notNull(), ordinal: integer().notNull(),
  start: date().notNull(), until: date(),
}, t => [
  primaryKey({name:"scenario_saving_pk",columns:[t.householdId,t.planId,t.ordinal]}),
  foreignKey({name:"saving_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[householdScenarioPlan.householdId,householdScenarioPlan.planId]}).onDelete("cascade"),
  foreignKey({name:"saving_account_fk",columns:[t.householdId,t.accountId],foreignColumns:[financialAccount.householdId,financialAccount.id]}),
  check("saving_dates_amount",sql`${t.amount} > 0 and (${t.until} is null or ${t.until} > ${t.start})`),
]);

export const scenarioRental = pgTable("household_scenario_rental", {
  ...planColumns(), existing:boolean().notNull(), start:date().notNull(), value:decimal().notNull(),
  region:text().notNull(), additional:boolean().notNull(), costBasis:decimal().notNull(),
  purchaseFees:decimal().notNull(), saleFees:decimal().notNull(), rent:decimal().notNull(),
  vacancy:decimal().notNull(), management:decimal().notNull(), repairs:decimal().notNull(),
  insurance:decimal().notNull(), growth:decimal().notNull(), loan:decimal().notNull(),
  interestOnly:boolean().notNull(), rate:decimal().notNull(), years:integer().notNull(),
  resetDate:date(), resetRate:decimal().notNull(), resetFee:decimal().notNull(),
  saleDate:date(), benchmarkRate:decimal().notNull(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId]}),
  foreignKey({name:"rental_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[householdScenarioPlan.householdId,householdScenarioPlan.planId]}).onDelete("cascade"),
]);
export const scenarioLandlord = pgTable("household_scenario_landlord", {
  ...planColumns(), personId:uuid().notNull(), ordinal:integer().notNull(), share:decimal().notNull(),
  income:decimal().notNull(), laterIncome:decimal().notNull(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId,t.personId]}),
  foreignKey({name:"landlord_rental_fk",columns:[t.householdId,t.planId],foreignColumns:[scenarioRental.householdId,scenarioRental.planId]}).onDelete("cascade"),
  foreignKey({name:"landlord_person_fk",columns:[t.householdId,t.planId,t.personId],foreignColumns:[householdScenarioMember.householdId,householdScenarioMember.planId,householdScenarioMember.personId]}).onDelete("cascade"),
]);

const quoteColumns = () => ({
  wait: integer().notNull(), limit: integer().notNull(),
  monthly: decimal().notNull(), premium: decimal().notNull(), lump: decimal().notNull(),
  coverEnd: date(), exclusions: text(), benefitTaxPercent: decimal(), lumpDelay: integer(),
  provider: text(), product: text(), occupation: text(), premiumBasis: text(),
  premiumWaiver: text(), indexation: text(), reviewNotes: text(), declinedPercent: decimal(),
});

export const scenarioProtection = pgTable("household_scenario_protection", {
  ...planColumns(), personId: uuid().notNull(), type: text().notNull(), incident: date().notNull(),
  absent: integer().notNull(), ...quoteColumns(),
  annualPay: decimal(), weeklyEarnings: decimal(), jurisdiction: text(), otherIncome: decimal(),
  esa: text(), esaUntil: date(), pensionFrom: date(), weeklyPension: decimal(), creditSsp: boolean(),
  retirementPersonId: uuid(), retirementUntil: date(),
  sickPay: decimal(), sickMonths: integer(), initialCost: decimal(), monthlyCost: decimal(),
  existingLump: decimal(), support: decimal(), both: boolean(), combine: boolean(),
  mortality: text(), incidence: decimal(), recovery: decimal(), maxRisk: decimal(), discount: decimal(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId]}),
  foreignKey({name:"protection_retirement_member_fk",columns:[t.householdId,t.planId,t.retirementPersonId],foreignColumns:[householdScenarioMember.householdId,householdScenarioMember.planId,householdScenarioMember.personId]}).onDelete("cascade"),
  foreignKey({name:"protection_member_fk",columns:[t.householdId,t.planId,t.personId],foreignColumns:[householdScenarioMember.householdId,householdScenarioMember.planId,householdScenarioMember.personId]}).onDelete("cascade"),
]);

export const scenarioQuote = pgTable("household_scenario_quote", {
  ...planColumns(), ordinal: integer().notNull(), ...quoteColumns(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId,t.ordinal]}),
  foreignKey({name:"quote_protection_fk",columns:[t.householdId,t.planId],foreignColumns:[scenarioProtection.householdId,scenarioProtection.planId]}).onDelete("cascade"),
]);

export const householdScenarioEvent = pgTable("household_scenario_event", {
  ...planColumns(),
  eventKey: text().notNull(),
  ordinal: integer().notNull(),
  kind: text().notNull(),
  label: text().notNull(),
  date: date().notNull(),
  through: date(),
  creditFrom: date(), creditThrough: date(),
  personId: uuid(),
  jobId: text(),
  amount: decimal(),
  monthlyTakeHome: decimal(),
  monthlyPension: decimal(),
  dayRate: decimal(),
  daysPerWeek: decimal(),
  weeksOff: decimal(),
  annualCosts: decimal(),
  directorSalary: decimal(),
  jurisdiction: text(),
  propertyId: uuid(),
  cashId: uuid(),
  mortgageId: uuid(),
  retain: boolean(), salePrice: decimal(),
  replacementPrice: decimal(), monthlyRent: decimal(),
  fees: decimal(),
  tax: decimal(),
}, (t) => [
  primaryKey({columns:[t.householdId,t.planId,t.eventKey]}),
  foreignKey({name:"scenario_event_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[householdScenarioPlan.householdId,householdScenarioPlan.planId]}).onDelete("cascade"),
  foreignKey({name:"scenario_event_person_fk",columns:[t.householdId,t.planId,t.personId],foreignColumns:[householdScenarioMember.householdId,householdScenarioMember.planId,householdScenarioMember.personId]}).onDelete("cascade"),
  ...([t.propertyId,t.cashId,t.mortgageId]).map(column=>foreignKey({name:`scenario_event_${column.name}_fk`,columns:[t.householdId,column],foreignColumns:[financialAccount.householdId,financialAccount.id]})),
]);

export const savingScenarioPlan = pgTable("saving_scenario_plan", {
  ...planColumns(),
  personId: uuid().notNull(),
  name: text().notNull(),
  startDate: date().notNull(),
  retirementDate: date().notNull(),
  annualExtra: decimal().notNull(),
  allowanceDate: date().notNull(),
  isaUsed: decimal().notNull(),
  pensionPaid: decimal(),
  shockPercent: decimal().notNull(),
}, (t) => [
  primaryKey({columns:[t.householdId,t.planId]}),
  foreignKey({name:"saving_scenario_version_fk",columns:[t.householdId,t.planId],foreignColumns:[planRecord.householdId,planRecord.id]}).onDelete("cascade"),
  foreignKey({name:"saving_scenario_person_fk",columns:[t.householdId,t.personId],foreignColumns:[financialEntity.householdId,financialEntity.id]}).onDelete("cascade"),
  check("saving_scenario_inputs",sql`${t.annualExtra} > 0 AND ${t.isaUsed} >= 0 AND ${t.pensionPaid} >= 0 AND ${t.shockPercent} BETWEEN 0 AND 100`),
]);

export const savingScenarioTier = pgTable("saving_scenario_tier", {
  ...planColumns(),
  employeeRateUpToBasisPoints: integer().notNull(),
  matchRatioBasisPoints: integer().notNull(),
}, (t) => [
  primaryKey({name:"saving_scenario_tier_pk",columns:[t.householdId,t.planId,t.employeeRateUpToBasisPoints]}),
  foreignKey({name:"saving_tier_plan_fk",columns:[t.householdId,t.planId],foreignColumns:[savingScenarioPlan.householdId,savingScenarioPlan.planId]}).onDelete("cascade"),
  check("saving_tier_rates",sql`${t.employeeRateUpToBasisPoints} BETWEEN 1 AND 10000 AND ${t.matchRatioBasisPoints} BETWEEN 0 AND 100000`),
]);

export const fundScenarioPlan = pgTable("fund_scenario_plan", {
  ...planColumns(),
  personId: uuid().notNull(),
  accountId: uuid(),
  name: text().notNull(),
  date: date().notNull(),
  isin: text(),
  jurisdiction: text().notNull(),
  fund: text().notNull(),
  rules: text().notNull(),
  amount: decimal().notNull(),
  pooledCost: decimal().notNull(),
  isa: decimal().notNull(),
  pay: decimal().notNull(),
  totalReturn: decimal().notNull(),
  incomeYield: decimal().notNull(),
  dividends: decimal().notNull(),
  interest: decimal().notNull(),
  gains: decimal().notNull(),
  workingYears: integer().notNull(),
  retirementYears: integer().notNull(),
  retirementIncome: decimal().notNull(),
  draw: decimal().notNull(),
  firstRoom: decimal().notNull(),
  laterRoom: decimal().notNull(),
  exemptOnly: boolean().notNull(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId]}),
  foreignKey({name:"fund_scenario_version_fk",columns:[t.householdId,t.planId],foreignColumns:[planRecord.householdId,planRecord.id]}).onDelete("cascade"),
  foreignKey({name:"fund_scenario_member_fk",columns:[t.householdId,t.personId],foreignColumns:[financialEntity.householdId,financialEntity.id]}).onDelete("cascade"),
  foreignKey({name:"fund_scenario_account_fk",columns:[t.householdId,t.accountId],foreignColumns:[financialAccount.householdId,financialAccount.id]}).onDelete("cascade"),
  check("fund_scenario_amounts",sql`least(${t.amount},${t.pooledCost},${t.isa},${t.pay},${t.dividends},${t.interest},${t.gains},${t.retirementIncome},${t.draw},${t.firstRoom},${t.laterRoom}) >= 0`),
  check("fund_scenario_horizon",sql`${t.workingYears} >= 0 and ${t.retirementYears} >= 0 and ${t.workingYears} + ${t.retirementYears} between 1 and 100`),
  check("fund_scenario_rates",sql`${t.totalReturn} > -1 and ${t.totalReturn} <= 1 and ${t.incomeYield} between 0 and 1`),
]);

export const brokerEntryRow = pgTable("broker_entry", {
  ...planColumns(),
  ordinal: integer().notNull(),
  ref: text().notNull(),
  date: date().notNull(),
  kind: text().notNull(),
  units: numeric({precision:24, scale:12}).notNull(),
  amount: pence().notNull(),
  fees: pence().notNull(),
}, t => [
  primaryKey({columns:[t.householdId,t.planId,t.ref]}),
  foreignKey({name:"broker_entry_fund_fk",columns:[t.householdId,t.planId],foreignColumns:[fundScenarioPlan.householdId,fundScenarioPlan.planId]}).onDelete("cascade"),
  check("broker_entry_nonnegative",sql`least(${t.units},${t.amount},${t.fees}) >= 0`),
]);

export const scenarioPropertyChange = pgTable(
  "scenario_property_change",
  {
    ...propertyPeriodColumns(),
    ordinal: integer().notNull(),
    propertyId: uuid().notNull(),
    saleFees: decimal().notNull(),
  },
  (t) => [
    primaryKey({
      name: "scenario_property_change_pk",
      columns: [t.householdId, t.planId, t.propertyId, t.date],
    }),
    foreignKey({
      name: "change_scenario_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [householdScenarioPlan.householdId, householdScenarioPlan.planId],
    }).onDelete("cascade"),
    foreignKey({
      name: "change_property_fk",
      columns: [t.householdId, t.propertyId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }),
    check("property_change_use", sql`${t.use} in ('home','rental','second','vacant','sell')`),
  ],
);
