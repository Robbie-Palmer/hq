import { ACCOUNT_WRAPPERS } from "personal-finance-contracts/account-wrapper";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { HOUSEHOLD_RELATIONSHIP_KINDS } from "personal-finance-contracts/household-relationships";
import { user } from "./runtime-schema";

export const householdRole = pgEnum("household_role", ["owner", "editor", "viewer"]);
export const membershipStatus = pgEnum("membership_status", ["invited", "active", "revoked"]);
export const financialEntityKind = pgEnum("financial_entity_kind", [
  "person", "household_pool", "business", "trust", "other",
]);
export const assetType = pgEnum("finance_asset_type", [
  "cash", "stocks", "bonds", "reits", "crypto", "property", "mortgage", "debt",
]);
export const accountWrapper = pgEnum("finance_account_wrapper", ACCOUNT_WRAPPERS);
export const liquidityTier = pgEnum("finance_liquidity_tier", ["cash", "liquid", "illiquid"]);
export const sourceKind = pgEnum("finance_source_kind", [
  "manual", "legacy_json", "file_import", "provider", "reference", "derived",
]);
export const financialRecordKind = pgEnum("financial_record_kind", [
  "balance", "capital_flow", "income", "salary", "transfer", "holding", "price", "exchange_rate",
]);
export const capitalFlowKind = pgEnum("capital_flow_kind", [
  "personal_saving", "debt_principal", "external",
]);
export const planRecordKind = pgEnum("plan_record_kind", [
  "account", "account_expected_return", "recurring_flow", "planned_expenditure", "household_settings",
  "mortgage_terms", "account_ownership",
  "future_cash_flow", "planning_case", "emergency_fund",
  "forecast_assumption_set", "spending_baseline",
  "financial_decision", "mortgage_scenario",
  "job_move_scenario", "tax_position", "fx_decision",
  "growth_draft", "retirement_draft", "household_scenario", "saving_scenario", "fund_scenario",
  "property_history",
]);
export const mortgageScheduleKind = pgEnum("mortgage_schedule_kind", ["fee", "overpayment", "term_change", "recorded_payment"]);
export const flowFrequency = pgEnum("flow_frequency", ["weekly", "monthly", "quarterly", "yearly"]);
export const recurringCompensationKind = pgEnum("recurring_compensation_kind", [
  "takeHomeIncome", "sideIncome", "employeePension", "employerPension",
]);
export const salaryPayFrequency = pgEnum("salary_pay_frequency", [
  "weekly", "fortnightly", "fourWeekly", "monthly", "quarterly", "annual", "irregular",
]);
export const salaryAmountKind = pgEnum("salary_amount_kind", ["annualSalary", "periodPay"]);
export const salaryPensionParty = pgEnum("salary_pension_party", ["employee", "employer"]);
export const salaryPensionArrangement = pgEnum("salary_pension_arrangement", [
  "salarySacrifice", "netPay", "reliefAtSource", "none", "other", "unknown",
]);
export const salaryPensionBasis = pgEnum("salary_pension_basis", [
  "grossPay", "qualifyingEarnings", "pensionablePay", "unknown",
]);
export const employerPensionPolicyKind = pgEnum("employer_pension_policy_kind", [
  "none", "unknown", "explicit-amount", "flat-rate", "matching",
]);
export const workplacePensionBasis = pgEnum("workplace_pension_basis", [
  "gross-pay", "qualifying-earnings", "pensionable-pay",
]);
export const calculationStatus = pgEnum("calculation_status", ["running", "succeeded", "failed"]);
export const calculationValueKind = pgEnum("calculation_value_kind", [
  "amount", "rate", "count", "date", "text", "boolean",
]);
export const commandStatus = pgEnum("finance_command_status", ["running", "completed", "rejected"]);

export const household = pgTable("household", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  createdByUserId: text().notNull().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp({ withTimezone: true }),
}, (table) => [
  check("household_name_not_blank_check", sql`btrim(${table.name}) <> ''`),
  index("household_created_by_user_idx").on(table.createdByUserId),
]);

export const householdMembership = pgTable("household_membership", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  userId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
  role: householdRole().notNull(),
  status: membershipStatus().notNull(),
  invitedByUserId: text().references(() => user.id, { onDelete: "restrict" }),
  invitedAt: timestamp({ withTimezone: true }),
  activatedAt: timestamp({ withTimezone: true }),
  revokedAt: timestamp({ withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.userId] }),
  index("household_membership_user_status_idx").on(table.userId, table.status, table.householdId),
  check("household_membership_state_check", sql`(
    (${table.status} = 'invited' and ${table.invitedAt} is not null and ${table.activatedAt} is null and ${table.revokedAt} is null)
    or (${table.status} = 'active' and ${table.activatedAt} is not null and ${table.revokedAt} is null)
    or (${table.status} = 'revoked' and ${table.revokedAt} is not null)
  )`),
]);

export const householdState = pgTable("household_state", {
  householdId: uuid().primaryKey().references(() => household.id, { onDelete: "cascade" }),
  revision: bigint({ mode: "number" }).notNull().default(0),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [check("household_state_revision_check", sql`${table.revision} >= 0`)]);

export const financialEntity = pgTable("financial_entity", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  externalKey: text(),
  kind: financialEntityKind().notNull(),
  name: text().notNull(),
  birthMonth: text(),
  defaultCashAccountId: uuid(),
  authenticatedUserId: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp({ withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  uniqueIndex("financial_entity_external_key_uidx").on(table.householdId, table.externalKey).where(sql`${table.externalKey} is not null`),
  foreignKey({
    name: "person_default_cash_account_fk",
    columns: [table.householdId, table.defaultCashAccountId],
    foreignColumns: [financialAccount.householdId, financialAccount.id],
  }),
  check("financial_entity_external_key_check", sql`${table.externalKey} is null or btrim(${table.externalKey}) <> ''`),
  check("financial_entity_birth_month_check", sql`${table.birthMonth} is null or (${table.kind} = 'person' and ${table.birthMonth} ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$')`),
  check("financial_entity_name_not_blank_check", sql`btrim(${table.name}) <> ''`),
]);

export const personStatePension = pgTable("person_state_pension", {
  householdId: uuid().notNull(),
  personId: uuid().notNull(),
  startDate: date().notNull(),
  asOfDate: date().notNull(),
  source: text().notNull(),
  annualNet: numeric({ precision: 9, scale: 2, mode: "number" }).notNull(),
  qualifyingYears: integer(),
  accruedNet: numeric({ precision: 9, scale: 2, mode: "number" }),
}, (t) => [
  primaryKey({ columns: [t.householdId, t.personId] }),
  foreignKey({
    name: "state_pension_person_fk",
    columns: [t.householdId, t.personId],
    foreignColumns: [financialEntity.householdId, financialEntity.id],
  }).onDelete("cascade"),
  check("state_pension_amounts", sql`${t.annualNet} > 0 and (${t.accruedNet} is null or (${t.accruedNet} >= 0 and ${t.qualifyingYears} is not null))`),
  check("state_pension_years", sql`${t.qualifyingYears} between 0 and 60`),
  check("state_pension_source", sql`length(btrim(${t.source})) between 1 and 120`),
]);

export const householdRelationshipKind = pgEnum("household_relationship_kind", HOUSEHOLD_RELATIONSHIP_KINDS);

export const householdRelationship = pgTable("household_relationship", {
  householdId: uuid().notNull(),
  firstEntityId: uuid().notNull(),
  secondEntityId: uuid().notNull(),
  kind: householdRelationshipKind().notNull(),
  plannedKind: householdRelationshipKind(),
  plannedFor: text(),
}, (table) => [
  primaryKey({ name: "household_relationship_pk", columns: [table.householdId, table.firstEntityId, table.secondEntityId] }),
  foreignKey({
    columns: [table.householdId, table.firstEntityId],
    foreignColumns: [financialEntity.householdId, financialEntity.id],
    name: "household_relationship_first_person_fk",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.householdId, table.secondEntityId],
    foreignColumns: [financialEntity.householdId, financialEntity.id],
    name: "household_relationship_second_person_fk",
  }).onDelete("cascade"),
  check("household_relationship_plan_check", sql`(
    (${table.plannedKind} is null and ${table.plannedFor} is null)
    or (${table.plannedKind} is not null and ${table.plannedFor} is not null
      and ${table.plannedKind} <> ${table.kind}
      and ${table.plannedFor} ~ '^[0-9]{4}-(0[1-9]|1[0-2])(-[0-9]{2})?$')
  )`),
  check("household_relationship_ordered_pair_check", sql`${table.firstEntityId} < ${table.secondEntityId}`),
]);

export const hmrcEmploymentObservation = pgTable("hmrc_employment_observation", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  externalKey: text().notNull(),
  memberEntityId: uuid().notNull(),
  taxYear: char({ length: 7 }).notNull(),
  payeReference: text().notNull(),
  observedTaxablePay: numeric({ precision: 24, scale: 2 }),
  observedIncomeTax: numeric({ precision: 24, scale: 2 }),
  acceptedAt: timestamp({ withTimezone: true }).notNull(),
  correctsObservationId: uuid(),
  createdByUserId: text().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  foreignKey({ columns: [table.householdId, table.memberEntityId], foreignColumns: [financialEntity.householdId, financialEntity.id] }).onDelete("restrict"),
  foreignKey({ columns: [table.householdId, table.correctsObservationId], foreignColumns: [table.householdId, table.id] }).onDelete("restrict"),
  uniqueIndex("hmrc_employment_observation_external_uidx").on(table.householdId, table.externalKey),
  uniqueIndex("hmrc_employment_observation_one_correction_uidx").on(table.householdId, table.correctsObservationId).where(sql`${table.correctsObservationId} is not null`),
  index("hmrc_employment_observation_series_idx").on(table.householdId, table.memberEntityId, table.taxYear, table.payeReference),
  check("hmrc_employment_observation_external_key_check", sql`btrim(${table.externalKey}) <> ''`),
  check("hmrc_employment_observation_tax_year_check", sql`${table.taxYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
  check("hmrc_employment_observation_paye_check", sql`btrim(${table.payeReference}) <> ''`),
  check("hmrc_employment_observation_amount_check", sql`(${table.observedTaxablePay} is not null or ${table.observedIncomeTax} is not null) and (${table.observedTaxablePay} is null or ${table.observedTaxablePay} >= 0) and (${table.observedIncomeTax} is null or ${table.observedIncomeTax} >= 0)`),
  check("hmrc_employment_observation_not_self_correction_check", sql`${table.correctsObservationId} is null or ${table.correctsObservationId} <> ${table.id}`),
]);

export const hmrcEmploymentObservationSource = pgTable("hmrc_employment_observation_source", {
  householdId: uuid().notNull(),
  observationId: uuid().notNull(),
  ordinal: integer().notNull(),
  api: text().notNull(),
  version: text().notNull(),
  fingerprint: char({ length: 64 }).notNull(),
  importedAt: timestamp({ withTimezone: true }).notNull(),
  objectPath: text().notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.observationId, table.ordinal] }),
  foreignKey({ columns: [table.householdId, table.observationId], foreignColumns: [hmrcEmploymentObservation.householdId, hmrcEmploymentObservation.id] }).onDelete("cascade"),
  check("hmrc_employment_observation_source_ordinal_check", sql`${table.ordinal} >= 0`),
  check("hmrc_employment_observation_source_api_check", sql`(${table.api} = 'individual-income' and ${table.version} = '1.2') or (${table.api} = 'individual-tax' and ${table.version} = '1.1')`),
  check("hmrc_employment_observation_source_fingerprint_check", sql`${table.fingerprint} ~ '^[a-f0-9]{64}$'`),
  check("hmrc_employment_observation_source_path_check", sql`btrim(${table.objectPath}) <> ''`),
]);

export const hmrcEmploymentLabel = pgTable("hmrc_employment_label", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  externalKey: text().notNull(),
  memberEntityId: uuid().notNull(),
  taxYear: char({ length: 7 }).notNull(),
  payeReference: text().notNull(),
  label: text().notNull(),
  recordedAt: timestamp({ withTimezone: true }).notNull(),
  correctsLabelId: uuid(),
  createdByUserId: text().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  foreignKey({ columns: [table.householdId, table.memberEntityId], foreignColumns: [financialEntity.householdId, financialEntity.id] }).onDelete("restrict"),
  foreignKey({ columns: [table.householdId, table.correctsLabelId], foreignColumns: [table.householdId, table.id] }).onDelete("restrict"),
  uniqueIndex("hmrc_employment_label_external_uidx").on(table.householdId, table.externalKey),
  uniqueIndex("hmrc_employment_label_one_correction_uidx").on(table.householdId, table.correctsLabelId).where(sql`${table.correctsLabelId} is not null`),
  index("hmrc_employment_label_series_idx").on(table.householdId, table.memberEntityId, table.taxYear, table.payeReference),
  check("hmrc_employment_label_external_key_check", sql`btrim(${table.externalKey}) <> ''`),
  check("hmrc_employment_label_tax_year_check", sql`${table.taxYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
  check("hmrc_employment_label_paye_check", sql`btrim(${table.payeReference}) <> ''`),
  check("hmrc_employment_label_value_check", sql`btrim(${table.label}) <> '' and char_length(${table.label}) <= 120`),
  check("hmrc_employment_label_not_self_correction_check", sql`${table.correctsLabelId} is null or ${table.correctsLabelId} <> ${table.id}`),
]);

export const financialAccount = pgTable("financial_account", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  externalKey: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  uniqueIndex("financial_account_external_key_uidx").on(table.householdId, table.externalKey),
  check("financial_account_external_key_not_blank_check", sql`btrim(${table.externalKey}) <> ''`),
]);

export const accountOwnership = pgTable("account_ownership", {
  householdId: uuid().notNull(),
  id: uuid().notNull().defaultRandom(),
  accountId: uuid().notNull(),
  entityId: uuid().notNull(),
  planId: uuid(),
  validFrom: date().notNull(),
  validTo: date(),
  percentage: numeric({ precision: 9, scale: 8 }).notNull(),
  needsReview: boolean().notNull().default(false),
  createdByUserId: text().notNull().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.entityId], foreignColumns: [financialEntity.householdId, financialEntity.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  uniqueIndex("account_ownership_period_uidx").on(table.householdId, table.accountId, table.entityId, table.validFrom).where(sql`${table.planId} is null`),
  uniqueIndex("account_ownership_plan_entity_uidx").on(table.householdId, table.planId, table.entityId).where(sql`${table.planId} is not null`),
  check("account_ownership_period_check", sql`${table.validTo} is null or ${table.validTo} >= ${table.validFrom}`),
  check("account_ownership_percentage_check", sql`${table.percentage} > 0 and ${table.percentage} <= 1`),
]);

export const factSource = pgTable("fact_source", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  kind: sourceKind().notNull(),
  externalKey: text(),
  label: text(),
  sourceRevision: text(),
  contentSha256: char({ length: 64 }),
  createdByUserId: text().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  uniqueIndex("fact_source_external_uidx").on(table.householdId, table.kind, table.externalKey, table.sourceRevision).where(sql`${table.externalKey} is not null`),
  check("fact_source_sha256_check", sql`${table.contentSha256} is null or ${table.contentSha256} ~ '^[a-f0-9]{64}$'`),
]);

export const instrument = pgTable("financial_instrument", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  symbol: text().notNull(),
  name: text().notNull(),
  currency: char({ length: 3 }).notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  uniqueIndex("financial_instrument_symbol_uidx").on(table.householdId, table.symbol, table.currency),
  check("financial_instrument_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
]);

export const financialRecord = pgTable("financial_record", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  recordKind: financialRecordKind().notNull(),
  validFrom: date().notNull(),
  validTo: date(),
  acceptedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  sourceId: uuid().notNull(),
  correctsRecordId: uuid(),
  isVoid: boolean().notNull().default(false),
  createdByUserId: text().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  foreignKey({ columns: [table.householdId, table.sourceId], foreignColumns: [factSource.householdId, factSource.id] }).onDelete("restrict"),
  uniqueIndex("financial_record_one_correction_uidx").on(table.householdId, table.correctsRecordId).where(sql`${table.correctsRecordId} is not null`),
  index("financial_record_temporal_idx").on(table.householdId, table.recordKind, table.validFrom, table.acceptedAt),
  check("financial_record_period_check", sql`${table.validTo} is null or ${table.validTo} >= ${table.validFrom}`),
  check("financial_record_not_self_correction_check", sql`${table.correctsRecordId} is null or ${table.correctsRecordId} <> ${table.id}`),
]);

export const balanceFact = pgTable("balance_fact", {
  householdId: uuid().notNull(), recordId: uuid().notNull(), accountId: uuid().notNull(),
  balance: numeric({ precision: 24, scale: 8 }).notNull(), currency: char({ length: 3 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  check("balance_fact_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
]);

export const capitalFlowFact = pgTable("capital_flow_fact", {
  householdId: uuid().notNull(), recordId: uuid().notNull(), accountId: uuid().notNull(),
  amount: numeric({ precision: 24, scale: 8 }).notNull(), currency: char({ length: 3 }).notNull(), flowKind: capitalFlowKind().notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  check("capital_flow_fact_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
]);

export const incomeFact = pgTable("income_fact", {
  // Unassigned historical records belong to the original primary series.
  personId: uuid(),
  householdId: uuid().notNull(), recordId: uuid().notNull(),
  amount: numeric({ precision: 24, scale: 8 }).notNull(), currency: char({ length: 3 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ name: "income_fact_person_fk", columns: [table.householdId, table.personId], foreignColumns: [financialEntity.householdId, financialEntity.id] }).onDelete("cascade"),
  check("income_fact_amount_check", sql`${table.amount} >= 0`),
  check("income_fact_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
]);

export const salaryEmployment = pgTable("salary_employment", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  externalKey: text().notNull(),
  personName: text().notNull(),
  employerName: text().notNull(),
  jurisdiction: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  uniqueIndex("salary_employment_external_key_uidx").on(table.householdId, table.externalKey),
  check("salary_employment_values_check", sql`btrim(${table.externalKey}) <> '' and btrim(${table.personName}) <> '' and btrim(${table.employerName}) <> '' and btrim(${table.jurisdiction}) <> ''`),
]);

export const salaryFact = pgTable("salary_fact", {
  householdId: uuid().notNull(),
  recordId: uuid().notNull(),
  employmentId: uuid().notNull(),
  externalKey: text().notNull(),
  currency: char({ length: 3 }).notNull(),
  effectiveStart: date().notNull(),
  effectiveEnd: date(),
  payFrequency: salaryPayFrequency().notNull(),
  amountKind: salaryAmountKind().notNull(),
  workFraction: numeric({ precision: 9, scale: 8 }),
  grossPay: numeric({ precision: 24, scale: 8 }),
  baseSalary: numeric({ precision: 24, scale: 8 }),
  variablePay: numeric({ precision: 24, scale: 8 }),
  pensionablePay: numeric({ precision: 24, scale: 8 }),
  taxablePay: numeric({ precision: 24, scale: 8 }),
  takeHomePay: numeric({ precision: 24, scale: 8 }),
  observedIncomeTax: numeric({ precision: 24, scale: 8 }),
  observedEmployeeNationalInsurance: numeric({ precision: 24, scale: 8 }),
  otherDeductions: numeric({ precision: 24, scale: 8 }),
  otherTaxableIncome: numeric({ precision: 24, scale: 8 }),
  taxCode: text(),
  nationalInsuranceCategory: text(),
  isCompanyDirector: boolean(),
  sourceRow: integer(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  uniqueIndex("salary_fact_external_key_uidx").on(table.householdId, table.externalKey),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.employmentId], foreignColumns: [salaryEmployment.householdId, salaryEmployment.id] }).onDelete("restrict"),
  check("salary_fact_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
  check("salary_fact_period_check", sql`${table.effectiveEnd} is null or ${table.effectiveEnd} >= ${table.effectiveStart}`),
  check("salary_fact_work_fraction_check", sql`${table.workFraction} is null or (${table.workFraction} > 0 and ${table.workFraction} <= 1)`),
  check("salary_fact_pay_check", sql`(${table.grossPay} is not null and ${table.grossPay} > 0) or (${table.takeHomePay} is not null and ${table.takeHomePay} >= 0)`),
  check("salary_fact_nonnegative_values_check", sql`
    (${table.baseSalary} is null or ${table.baseSalary} >= 0)
    and (${table.variablePay} is null or ${table.variablePay} >= 0)
    and (${table.pensionablePay} is null or ${table.pensionablePay} >= 0)
    and (${table.taxablePay} is null or ${table.taxablePay} >= 0)
    and (${table.takeHomePay} is null or ${table.takeHomePay} >= 0)
    and (${table.observedIncomeTax} is null or ${table.observedIncomeTax} >= 0)
    and (${table.observedEmployeeNationalInsurance} is null or ${table.observedEmployeeNationalInsurance} >= 0)
    and (${table.otherDeductions} is null or ${table.otherDeductions} >= 0)
    and (${table.otherTaxableIncome} is null or ${table.otherTaxableIncome} >= 0)
  `),
  check("salary_fact_text_check", sql`btrim(${table.externalKey}) <> '' and (${table.taxCode} is null or btrim(${table.taxCode}) <> '') and (${table.nationalInsuranceCategory} is null or btrim(${table.nationalInsuranceCategory}) <> '')`),
  check("salary_fact_source_row_check", sql`${table.sourceRow} is null or ${table.sourceRow} > 0`),
]);

export const salaryPensionContributionFact = pgTable("salary_pension_contribution_fact", {
  householdId: uuid().notNull(),
  recordId: uuid().notNull(),
  party: salaryPensionParty().notNull(),
  arrangement: salaryPensionArrangement().notNull(),
  amount: numeric({ precision: 24, scale: 8 }),
  rate: numeric({ precision: 20, scale: 12 }),
  basis: salaryPensionBasis().notNull(),
  effectiveStart: date(),
  effectiveEnd: date(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId, table.party] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [salaryFact.householdId, salaryFact.recordId] }).onDelete("cascade"),
  check("salary_pension_contribution_value_check", sql`
    num_nonnulls(${table.amount}, ${table.rate}) <= 1
    and (${table.amount} is null or ${table.amount} >= 0)
    and (${table.rate} is null or (${table.rate} >= 0 and ${table.rate} <= 1))
  `),
  check("salary_pension_contribution_period_check", sql`${table.effectiveEnd} is null or ${table.effectiveStart} is null or ${table.effectiveEnd} >= ${table.effectiveStart}`),
]);

export const salaryEmployerPensionPolicyFact = pgTable("salary_employer_pension_policy_fact", {
  householdId: uuid().notNull(),
  recordId: uuid().notNull(),
  kind: employerPensionPolicyKind().notNull(),
  basis: workplacePensionBasis(),
  amountPence: bigint({ mode: "number" }),
  rateBasisPoints: integer(),
  schemeMinimumRateBasisPoints: integer(),
  maximumRateBasisPoints: integer(),
  maximumAmountPence: bigint({ mode: "number" }),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [salaryFact.householdId, salaryFact.recordId] }).onDelete("cascade"),
  check("salary_employer_pension_policy_values_check", sql`
    (${table.amountPence} is null or ${table.amountPence} >= 0)
    and (${table.rateBasisPoints} is null or (${table.rateBasisPoints} >= 0 and ${table.rateBasisPoints} <= 10000))
    and (${table.schemeMinimumRateBasisPoints} is null or (${table.schemeMinimumRateBasisPoints} >= 0 and ${table.schemeMinimumRateBasisPoints} <= 10000))
    and (${table.maximumRateBasisPoints} is null or (${table.maximumRateBasisPoints} >= 0 and ${table.maximumRateBasisPoints} <= 10000))
    and (${table.maximumAmountPence} is null or ${table.maximumAmountPence} >= 0)
  `),
  check("salary_employer_pension_policy_shape_check", sql`
    (${table.kind} in ('none', 'unknown') and num_nonnulls(${table.basis}, ${table.amountPence}, ${table.rateBasisPoints}, ${table.schemeMinimumRateBasisPoints}, ${table.maximumRateBasisPoints}, ${table.maximumAmountPence}) = 0)
    or (${table.kind} = 'explicit-amount' and ${table.amountPence} is not null and num_nonnulls(${table.basis}, ${table.rateBasisPoints}, ${table.schemeMinimumRateBasisPoints}, ${table.maximumRateBasisPoints}, ${table.maximumAmountPence}) = 0)
    or (${table.kind} = 'flat-rate' and ${table.basis} is not null and ${table.rateBasisPoints} is not null and ${table.schemeMinimumRateBasisPoints} is not null and ${table.amountPence} is null)
    or (${table.kind} = 'matching' and ${table.basis} is not null and ${table.schemeMinimumRateBasisPoints} is not null and ${table.amountPence} is null and ${table.rateBasisPoints} is null)
  `),
]);

export const salaryEmployerPensionMatchingTierFact = pgTable("salary_employer_pension_matching_tier_fact", {
  householdId: uuid().notNull(),
  recordId: uuid().notNull(),
  ordinal: integer().notNull(),
  employeeRateUpToBasisPoints: integer().notNull(),
  matchRatioBasisPoints: integer().notNull(),
}, (table) => [
  primaryKey({ name: "salary_pension_matching_tier_pk", columns: [table.householdId, table.recordId, table.ordinal] }),
  foreignKey({ name: "salary_pension_matching_tier_policy_fk", columns: [table.householdId, table.recordId], foreignColumns: [salaryEmployerPensionPolicyFact.householdId, salaryEmployerPensionPolicyFact.recordId] }).onDelete("cascade"),
  check("salary_employer_pension_matching_tier_values_check", sql`${table.ordinal} >= 0 and ${table.employeeRateUpToBasisPoints} >= 0 and ${table.employeeRateUpToBasisPoints} <= 10000 and ${table.matchRatioBasisPoints} >= 0 and ${table.matchRatioBasisPoints} <= 100000`),
]);

export const transferFact = pgTable("transfer_fact", {
  householdId: uuid().notNull(), recordId: uuid().notNull(), externalKey: text().notNull(), fromAccountId: uuid(), toAccountId: uuid(),
  amount: numeric({ precision: 24, scale: 8 }).notNull(), currency: char({ length: 3 }).notNull(),
  receivedAmount: numeric({ precision: 24, scale: 8 }), receivedCurrency: char({ length: 3 }),
  feeAmount: numeric({ precision: 24, scale: 8 }).notNull().default("0"), conversionProvider: text(),
  flowPlanId: uuid(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.fromAccountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.toAccountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  foreignKey({ name: "transfer_fact_flow_plan_fk", columns: [table.householdId, table.flowPlanId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  index("transfer_fact_flow_plan_idx").on(table.householdId, table.flowPlanId),
  uniqueIndex("transfer_fact_external_key_uidx").on(table.householdId, table.externalKey),
  check("transfer_fact_external_key_not_blank_check", sql`btrim(${table.externalKey}) <> ''`),
  check("transfer_fact_endpoint_check", sql`${table.fromAccountId} is not null or ${table.toAccountId} is not null`),
  check("transfer_fact_amount_check", sql`${table.amount} > 0 and ${table.feeAmount} >= 0`),
  check("transfer_fact_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR') and (${table.receivedCurrency} is null or ${table.receivedCurrency} in ('GBP', 'USD', 'EUR'))`),
]);

export const holdingFact = pgTable("holding_fact", {
  householdId: uuid().notNull(), recordId: uuid().notNull(), accountId: uuid().notNull(), instrumentId: uuid().notNull(),
  quantity: numeric({ precision: 30, scale: 12 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.instrumentId], foreignColumns: [instrument.householdId, instrument.id] }).onDelete("cascade"),
  check("holding_fact_quantity_check", sql`${table.quantity} >= 0`),
]);

export const priceFact = pgTable("price_fact", {
  householdId: uuid().notNull(), recordId: uuid().notNull(), instrumentId: uuid().notNull(),
  price: numeric({ precision: 24, scale: 8 }).notNull(), currency: char({ length: 3 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.instrumentId], foreignColumns: [instrument.householdId, instrument.id] }).onDelete("cascade"),
  check("price_fact_value_check", sql`${table.price} >= 0 and ${table.currency} in ('GBP', 'USD', 'EUR')`),
]);

export const exchangeRateFact = pgTable("exchange_rate_fact", {
  householdId: uuid().notNull(), recordId: uuid().notNull(), fromCurrency: char({ length: 3 }).notNull(),
  toCurrency: char({ length: 3 }).notNull(), rate: numeric({ precision: 20, scale: 12 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.recordId] }),
  foreignKey({ columns: [table.householdId, table.recordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("cascade"),
  check("exchange_rate_fact_value_check", sql`${table.rate} > 0 and ${table.fromCurrency} in ('GBP', 'USD', 'EUR') and ${table.toCurrency} in ('GBP', 'USD', 'EUR') and ${table.fromCurrency} <> ${table.toCurrency}`),
]);

export const planRecord = pgTable("plan_record", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(), planKind: planRecordKind().notNull(), logicalId: uuid().notNull(), externalKey: text(), version: integer().notNull(),
  acceptedAt: timestamp({ withTimezone: true }).notNull().defaultNow(), supersedesPlanId: uuid(), isDeleted: boolean().notNull().default(false),
  createdByUserId: text().notNull().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  uniqueIndex("plan_record_logical_version_uidx").on(table.householdId, table.logicalId, table.version),
  uniqueIndex("plan_record_external_version_uidx").on(table.householdId, table.planKind, table.externalKey, table.version).where(sql`${table.externalKey} is not null`),
  uniqueIndex("plan_record_one_successor_uidx").on(table.householdId, table.supersedesPlanId).where(sql`${table.supersedesPlanId} is not null`),
  index("plan_record_current_idx").on(table.householdId, table.planKind, table.logicalId, table.version.desc()),
  check("plan_record_version_check", sql`${table.version} > 0`),
  check("plan_record_external_key_check", sql`${table.externalKey} is null or btrim(${table.externalKey}) <> ''`),
]);

export const accountPlan = pgTable("account_plan", {
  householdId: uuid().notNull(), planId: uuid().notNull(), accountId: uuid().notNull(), name: text().notNull(), provider: text().notNull(),
  currency: char({ length: 3 }).notNull(), assetType: assetType().notNull(), liquidity: liquidityTier().notNull(), linkedAccountId: uuid(),
  taxWrapper: accountWrapper(),
  openedOn: date().notNull(), closedOn: date(),
  expectedAnnualReturn: numeric({ precision: 20, scale: 12 }).notNull().default("0"),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  // Migration 0010 defers the check so household-wide cascades can remove both sides.
  foreignKey({ columns: [table.householdId, table.linkedAccountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("no action"),
  check("account_plan_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
  check("account_plan_period_check", sql`${table.closedOn} is null or ${table.closedOn} >= ${table.openedOn}`),
  check("account_plan_expected_return_check", sql`${table.expectedAnnualReturn} > -1`),
]);

export const accountExpectedReturnPlan = pgTable("account_expected_return_plan", {
  householdId: uuid().notNull(), planId: uuid().notNull(), accountId: uuid().notNull(), effectiveFrom: date().notNull(),
  annualRate: numeric({ precision: 20, scale: 12 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  check("account_expected_return_rate_check", sql`${table.annualRate} > -1`),
]);

export const mortgageTermsPlan = pgTable("mortgage_terms_plan", {
  householdId: uuid().notNull(), planId: uuid().notNull(), accountId: uuid().notNull(),
  firstPaymentDate: date().notNull(),
  remainingTermMonths: integer().notNull(),
  allowanceAmount: numeric({ precision: 24, scale: 8 }),
  allowanceChargeRate: numeric({ precision: 20, scale: 12 }),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.accountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  check("mortgage_terms_months_check", sql`${table.remainingTermMonths} > 0`),
  check("mortgage_terms_allowance_check", sql`(
    ${table.allowanceAmount} is null and ${table.allowanceChargeRate} is null
  ) or (
    ${table.allowanceAmount} is not null and ${table.allowanceAmount} >= 0
    and ${table.allowanceChargeRate} is not null and ${table.allowanceChargeRate} between 0 and 1
  )`),
]);

export const mortgageScheduleEntry = pgTable("mortgage_schedule_entry", {
  householdId: uuid().notNull(), planId: uuid().notNull(), kind: mortgageScheduleKind().notNull(),
  ordinal: integer().notNull(),
  effectiveOn: date().notNull(),
  amount: numeric({ precision: 24, scale: 8 }),
  remainingTermMonths: integer(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId, table.kind, table.ordinal] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [mortgageTermsPlan.householdId, mortgageTermsPlan.planId] }).onDelete("cascade"),
  check("mortgage_schedule_ordinal_check", sql`${table.ordinal} >= 0`),
  check("mortgage_schedule_entry_value_check", sql`(
    ${table.kind}::text in ('fee', 'overpayment', 'recorded_payment') and ${table.amount} is not null
    and ${table.amount} >= 0 and ${table.remainingTermMonths} is null
  ) or (
    ${table.kind} = 'term_change' and ${table.amount} is null
    and ${table.remainingTermMonths} is not null and ${table.remainingTermMonths} > 0
  )`),
]);

export const recurringFlowPlan = pgTable("recurring_flow_plan", {
  householdId: uuid().notNull(), planId: uuid().notNull(), name: text().notNull(), fromAccountId: uuid(), toAccountId: uuid(),
  amount: numeric({ precision: 24, scale: 8 }), currency: char({ length: 3 }).notNull(), formulaPercent: numeric({ precision: 20, scale: 12 }),
  formulaFloor: numeric({ precision: 24, scale: 8 }), grossAmount: numeric({ precision: 24, scale: 8 }),
  compensationKind: recurringCompensationKind(), receivedAmount: numeric({ precision: 24, scale: 8 }),
  receivedCurrency: char({ length: 3 }), conversionFeeAmount: numeric({ precision: 24, scale: 8 }), conversionProvider: text(),
  frequency: flowFrequency().notNull(), startOn: date().notNull(), endOn: date(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.fromAccountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.toAccountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  check("recurring_flow_plan_endpoint_check", sql`${table.fromAccountId} is not null or ${table.toAccountId} is not null`),
  check("recurring_flow_plan_distinct_endpoint_check", sql`${table.fromAccountId} is null or ${table.toAccountId} is null or ${table.fromAccountId} <> ${table.toAccountId}`),
  check("recurring_flow_plan_name_check", sql`btrim(${table.name}) <> ''`),
  check("recurring_flow_plan_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
  check("recurring_flow_plan_amount_check", sql`(
    ${table.amount} is not null and ${table.amount} > 0 and ${table.formulaPercent} is null and ${table.formulaFloor} is null
  ) or (
    ${table.amount} is null and ${table.formulaPercent} is not null and ${table.formulaPercent} > 0 and ${table.formulaPercent} < 1
    and ${table.formulaFloor} is not null and ${table.formulaFloor} >= 0
  )`),
  check("recurring_flow_plan_formula_frequency_check", sql`${table.formulaPercent} is null or ${table.frequency} = 'monthly'`),
  check("recurring_flow_plan_compensation_check", sql`${table.compensationKind} is null or (${table.fromAccountId} is null and ${table.toAccountId} is not null and ${table.amount} is not null)`),
  check("recurring_flow_plan_gross_amount_check", sql`${table.grossAmount} is null or (${table.compensationKind} is not null and ${table.compensationKind} = 'takeHomeIncome' and ${table.amount} is not null and ${table.grossAmount} >= ${table.amount})`),
  check("recurring_flow_plan_conversion_check", sql`(
    ${table.receivedAmount} is null and ${table.receivedCurrency} is null and ${table.conversionFeeAmount} is null and ${table.conversionProvider} is null
  ) or (
    ${table.amount} is not null and ${table.formulaPercent} is null and ${table.toAccountId} is not null
    and ${table.receivedAmount} is not null and ${table.receivedAmount} > 0
    and ${table.receivedCurrency} is not null and ${table.receivedCurrency} in ('GBP', 'USD', 'EUR') and ${table.receivedCurrency} <> ${table.currency}
    and (${table.conversionFeeAmount} is null or ${table.conversionFeeAmount} >= 0)
    and ${table.conversionProvider} is not null and btrim(${table.conversionProvider}) <> ''
  )`),
  check("recurring_flow_plan_period_check", sql`${table.endOn} is null or ${table.endOn} >= ${table.startOn}`),
]);

export const plannedExpenditurePlan = pgTable("planned_expenditure_plan", {
  householdId: uuid().notNull(), planId: uuid().notNull(), name: text().notNull(), amount: numeric({ precision: 24, scale: 8 }).notNull(),
  currency: char({ length: 3 }).notNull(), dueOn: date().notNull(), fromAccountId: uuid().notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.fromAccountId], foreignColumns: [financialAccount.householdId, financialAccount.id] }).onDelete("cascade"),
  check("planned_expenditure_plan_value_check", sql`${table.amount} > 0 and ${table.currency} in ('GBP', 'USD', 'EUR')`),
]);

export const householdSettingsPlan = pgTable("household_settings_plan", {
  householdId: uuid().notNull(), planId: uuid().notNull(), baseCurrency: char({ length: 3 }).notNull(),
  expectedAnnualInflation: numeric({ precision: 20, scale: 12 }).notNull(), targetNetWorth: numeric({ precision: 24, scale: 8 }),
  targetIsReal: boolean().notNull().default(false), withdrawalRate: numeric({ precision: 20, scale: 12 }).notNull(), valuationMaxAgeDays: integer().notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.planId] }),
  foreignKey({ columns: [table.householdId, table.planId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("cascade"),
  check("household_settings_plan_values_check", sql`${table.baseCurrency} in ('GBP', 'USD', 'EUR') and ${table.expectedAnnualInflation} > -1 and (${table.targetNetWorth} is null or ${table.targetNetWorth} > 0) and ${table.withdrawalRate} > 0 and ${table.withdrawalRate} <= 1 and ${table.valuationMaxAgeDays} >= 0`),
]);

export const calculationRun = pgTable("calculation_run", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }), id: uuid().notNull().defaultRandom(),
  calculationType: text().notNull(), algorithmVersion: text().notNull(), householdRevision: bigint({ mode: "number" }).notNull(),
  asOfDate: date().notNull(), asKnownAt: timestamp({ withTimezone: true }).notNull(), status: calculationStatus().notNull(),
  outputSha256: char({ length: 64 }), failureCode: text(), createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp({ withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.id] }),
  check("calculation_run_revision_check", sql`${table.householdRevision} >= 0`),
  check("calculation_run_sha256_check", sql`${table.outputSha256} is null or ${table.outputSha256} ~ '^[a-f0-9]{64}$'`),
]);

export const calculationInput = pgTable("calculation_input", {
  householdId: uuid().notNull(), calculationId: uuid().notNull(), ordinal: integer().notNull(), financialRecordId: uuid(), planRecordId: uuid(),
  inputSha256: char({ length: 64 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.calculationId, table.ordinal] }),
  foreignKey({ columns: [table.householdId, table.calculationId], foreignColumns: [calculationRun.householdId, calculationRun.id] }).onDelete("cascade"),
  foreignKey({ columns: [table.householdId, table.financialRecordId], foreignColumns: [financialRecord.householdId, financialRecord.id] }).onDelete("restrict"),
  foreignKey({ columns: [table.householdId, table.planRecordId], foreignColumns: [planRecord.householdId, planRecord.id] }).onDelete("restrict"),
  check("calculation_input_source_check", sql`num_nonnulls(${table.financialRecordId}, ${table.planRecordId}) = 1`),
]);

export const calculationResultValue = pgTable("calculation_result_value", {
  householdId: uuid().notNull(), calculationId: uuid().notNull(), ordinal: integer().notNull(), key: text().notNull(), valueKind: calculationValueKind().notNull(),
  numericValue: numeric({ precision: 30, scale: 12 }), textValue: text(), dateValue: date(), booleanValue: boolean(), currency: char({ length: 3 }),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.calculationId, table.ordinal] }),
  foreignKey({ columns: [table.householdId, table.calculationId], foreignColumns: [calculationRun.householdId, calculationRun.id] }).onDelete("cascade"),
  uniqueIndex("calculation_result_value_key_uidx").on(table.householdId, table.calculationId, table.key),
  check("calculation_result_value_one_value_check", sql`num_nonnulls(${table.numericValue}, ${table.textValue}, ${table.dateValue}, ${table.booleanValue}) = 1`),
]);

export const commandReceipt = pgTable("finance_command_receipt", {
  householdId: uuid().notNull().references(() => household.id, { onDelete: "cascade" }), idempotencyKey: uuid().notNull(),
  actorUserId: text().notNull().references(() => user.id, { onDelete: "restrict" }), operation: text().notNull(), requestSha256: char({ length: 64 }).notNull(),
  expectedRevision: bigint({ mode: "number" }), status: commandStatus().notNull(), responseStatus: integer(), resultRevision: bigint({ mode: "number" }),
  resultResourceType: text(), resultResourceId: uuid(), resultExternalKey: text(), errorCode: text(), createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp({ withTimezone: true }), expiresAt: timestamp({ withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.householdId, table.idempotencyKey] }),
  index("finance_command_receipt_expiry_idx").on(table.expiresAt),
  check("finance_command_receipt_request_sha256_check", sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`),
  check("finance_command_receipt_lifetime_check", sql`${table.expiresAt} >= ${table.createdAt} + interval '7 days'`),
  check("finance_command_receipt_external_key_check", sql`${table.resultExternalKey} is null or btrim(${table.resultExternalKey}) <> ''`),
]);

// Temporary synthetic seam retained for the isolated preview smoke check.
export const householdCanaryRecord = pgTable("household_canary_record", {
  id: text().primaryKey(), ownerUserId: text().notNull(), classification: text().notNull().default("synthetic-only"), label: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("household_canary_record_owner_user_id_idx").on(table.ownerUserId)]);

// Each edit is a complete revision of one agreement. A void preserves its history.
export const householdPosition = pgTable(
  "household_position",
  {
    householdId: uuid()
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    positionId: uuid().notNull(),
    revision: bigint({ mode: "number" }).notNull(),
    authorId: text()
      .notNull()
      .references(() => user.id),
    recordedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    voided: boolean().notNull().default(false),
    name: text().notNull(),
    kind: text({ enum: ["loan", "equity"] }).notNull(),
    creditor: uuid(),
    debtor: uuid(),
    outsideParty: text(),
    propertyKey: text(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.positionId, t.revision] }),
    foreignKey({
      name: "position_creditor_fk",
      columns: [t.householdId, t.creditor],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "position_debtor_fk",
      columns: [t.householdId, t.debtor],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "position_home_fk",
      columns: [t.householdId, t.propertyKey],
      foreignColumns: [financialAccount.householdId, financialAccount.externalKey],
    }).onDelete("cascade"),
    check(
      "position_parties",
      sql`num_nonnulls(${t.creditor},${t.debtor},${t.outsideParty}) = 2 and ${t.creditor} is distinct from ${t.debtor}`,
    ),
    check(
      "position_kind",
      sql`(${t.kind} = 'loan' and ${t.propertyKey} is null) or (${t.kind} = 'equity' and ${t.propertyKey} is not null and ${t.outsideParty} is null)`,
    ),
  ],
);

export const positionEntry = pgTable(
  "household_position_entry",
  {
    householdId: uuid().notNull(),
    positionId: uuid().notNull(),
    revision: bigint({ mode: "number" }).notNull(),
    ordinal: integer().notNull(),
    date: date().notNull(),
    kind: text({ enum: ["advance", "repayment", "balance"] }).notNull(),
    amountPence: bigint({ mode: "number" }).notNull(),
    accountKey: text(),
    transferKey: text(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.positionId, t.revision, t.ordinal] }),
    foreignKey({
      name: "entry_position_fk",
      columns: [t.householdId, t.positionId, t.revision],
      foreignColumns: [
        householdPosition.householdId,
        householdPosition.positionId,
        householdPosition.revision,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "entry_account_fk",
      columns: [t.householdId, t.accountKey],
      foreignColumns: [financialAccount.householdId, financialAccount.externalKey],
    }).onDelete("cascade"),
    foreignKey({
      name: "entry_transfer_fk",
      columns: [t.householdId, t.transferKey],
      foreignColumns: [transferFact.householdId, transferFact.externalKey],
    }).onDelete("cascade"),
    check(
      "entry_amount",
      sql`(${t.kind} = 'balance' and ${t.amountPence} >= 0) or (${t.kind} in ('advance','repayment') and ${t.amountPence} > 0)`,
    ),
  ],
);

// Single-subscriber provider cache. The market API checks the designated user before reads.
export const fundRefresh = pgTable("fund_refresh", {
  isin: text().notNull(),
  feed: text({ enum: ["prices", "holdings"] }).notNull(),
  retryAt: timestamp({ withTimezone: true }).notNull(),
  state: text({ enum: ["refreshing", "available", "unavailable"] }).notNull(),
}, t => [primaryKey({columns:[t.isin, t.feed]})]);

export const fundPrice = pgTable("fund_price", {
  isin: text().notNull(),
  date: date().notNull(),
  price: numeric({precision: 16, scale: 8, mode:"number"}).notNull(),
}, t => [
  primaryKey({columns:[t.isin,t.date]}),
  check("fund_price_positive", sql`${t.price} > 0`),
]);

export const fundWeight = pgTable("fund_weight", {
  isin: text().notNull(),
  date: date().notNull(),
  dimension: text({enum:["holding","country","sector"]}).notNull(),
  ordinal: integer().notNull(),
  label: text().notNull(),
  weight: numeric({precision: 12, scale: 10, mode:"number"}).notNull(),
}, t => [
  primaryKey({columns:[t.isin,t.date,t.ordinal]}),
  check("fund_weight_fraction",sql`${t.weight} >= 0 and ${t.weight} <= 1`),
]);

// Keep a generation after clearing all positions so a stale empty tab
// cannot repopulate a disclosure. No holding details survive the clear.
export const personalFundDisclosureRevision = pgTable("personal_fund_disclosure_revision", {
  userId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
  isin: text().notNull(),
  generation: uuid().notNull(),
}, t => [primaryKey({ columns: [t.userId, t.isin] })]);

// Personal disclosures never replace observations in the shared provider cache.
export const personalFundHolding = pgTable(
  "personal_fund_holding",
  {
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    isin: text().notNull(),
    date: date().notNull(),
    ordinal: integer().notNull(),
    name: text().notNull(),
    country: text(),
    sector: text(),
    weight: numeric({ precision: 12, scale: 10, mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.isin, t.ordinal] }),
    check("personal_fund_weight_fraction", sql`${t.weight} > 0 and ${t.weight} <= 1`),
  ],
);

// Private reference data. Source keys are display preferences, never authority to read an account.
export const personalCatalogue = pgTable("personal_catalogue", {
  userId: text().primaryKey().references(() => user.id, { onDelete: "cascade" }),
  revision: integer().notNull(),
});

export const personalFund = pgTable("personal_fund", {
  userId: text().notNull().references(() => personalCatalogue.userId, { onDelete: "cascade" }),
  isin: text().notNull(),
  name: text().notNull(),
  category: text().notNull(),
  policy: text().notNull(),
  hedging: text().notNull(),
  costBps: integer(),
  costDate: date(),
  reportDate: date(),
}, t => [primaryKey({ columns: [t.userId, t.isin] })]);

export const personalFundAllocation = pgTable("personal_fund_allocation", {
  userId: text().notNull(),
  householdId: uuid().notNull(),
  sourceId: text().notNull(),
  isin: text().notNull(),
  basisPoints: integer().notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.householdId, t.sourceId, t.isin] }),
  foreignKey({ columns: [t.userId, t.isin], foreignColumns: [personalFund.userId, personalFund.isin] }).onDelete("cascade"),
  check("fund_allocation_range", sql`${t.basisPoints} between 1 and 10000`),
]);

// User-approved position observations are independent of changing allocation preferences.
export const personalPosition = pgTable("personal_position", {
  userId: text().notNull().references(() => personalCatalogue.userId, { onDelete: "cascade" }),
  householdId: uuid().notNull(),
  sourceId: text().notNull(),
  isin: text().notNull(),
  date: date().notNull(),
  units: numeric({precision: 24, scale: 10, mode: "number"}).notNull(),
  cashMinor: bigint({mode:"number"}).notNull(),
  closingMinor: bigint({mode:"number"}),
}, t => [
  primaryKey({columns:[t.userId, t.householdId, t.sourceId, t.date]}),
  check("personal_position_units", sql`${t.units} >= 0`),
]);

export const propertyProfile = pgTable(
  "property_profile",
  {
    householdId: uuid().notNull(),
    planId: uuid().notNull(),
    country: text().notNull(),
    region: text().notNull(),
    purchasePrice: numeric({ mode: "number" }).notNull(),
    allowableCosts: numeric({ mode: "number" }).notNull(),
    receiptId: uuid(),
    expenseId: uuid(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.planId] }),
    foreignKey({
      name: "property_account_fk",
      columns: [t.householdId, t.planId],
      foreignColumns: [accountPlan.householdId, accountPlan.planId],
    }).onDelete("cascade"),
    ...[t.receiptId, t.expenseId].map((id, i) =>
      foreignKey({
        name: i ? "property_expense_fk" : "property_receipt_fk",
        columns: [t.householdId, id],
        foreignColumns: [financialAccount.householdId, financialAccount.id],
      }),
    ),
    check("property_price_check", sql`${t.purchasePrice} > 0 and ${t.allowableCosts} >= 0`),
  ],
);

export const propertyPeriodColumns = () => ({
  householdId: uuid().notNull(),
  planId: uuid().notNull(),
  date: date().notNull(),
  use: text().notNull(),
  rent: numeric({ mode: "number" }).notNull(),
  vacancy: numeric({ mode: "number" }).notNull(),
  management: numeric({ mode: "number" }).notNull(),
  repairs: numeric({ mode: "number" }).notNull(),
  insurance: numeric({ mode: "number" }).notNull(),
});
export const propertyPeriod = pgTable("property_period", propertyPeriodColumns(), (t) => [
  primaryKey({ columns: [t.householdId, t.planId, t.date] }),
  foreignKey({
    name: "property_period_fk",
    columns: [t.householdId, t.planId],
    foreignColumns: [propertyProfile.householdId, propertyProfile.planId],
  }).onDelete("cascade"),
  check("property_period_use", sql`${t.use} in ('home','rental','second','vacant')`),
]);

// A demo actor has no sign-in credentials and exactly one disposable household.
export const demoSession = pgTable("finance_demo_session", {
  tokenHash: char({ length: 64 }).primaryKey(),
  actorId: text().notNull().unique().references(() => user.id),
  householdId: uuid().notNull().unique().references(() => household.id),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  sourceHash: char({ length: 64 }).notNull(),
}, (t) => [
  index("finance_demo_expiry_idx").on(t.expiresAt),
  index("finance_demo_source_idx").on(t.sourceHash),
]);
