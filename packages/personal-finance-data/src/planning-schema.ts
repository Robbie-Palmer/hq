import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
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
import { financialAccount, financialEntity, planRecord } from "./project-schema";

const planColumns = () => ({
  householdId: uuid().notNull(),
  planId: uuid().notNull(),
});
const decimal = () => numeric({ mode: "number" });

export const flowKind = pgEnum("future_cash_flow_kind", ["commitment", "decision"]);
export const flowStatus = pgEnum("future_cash_flow_status", [
  "active",
  "cancelled",
  "considering",
  "selected",
  "declined",
]);
export const changeability = pgEnum("commitment_changeability", ["fixed", "variable"]);
export const reversibility = pgEnum("decision_reversibility", [
  "reversible",
  "partly-reversible",
  "irreversible",
]);
export const groupStatus = pgEnum("decision_group_status", ["considering", "committed"]);
export const stageDirection = pgEnum("future_cash_flow_direction", ["payment", "receipt"]);
export const actualDirection = pgEnum("actual_cash_flow_direction", [
  "payment",
  "refund",
  "receipt",
  "return",
]);
export const referenceKind = pgEnum("future_cash_flow_reference_kind", ["dependency", "alternative"]);
export const checklistStatus = pgEnum("planning_checklist_status", [
  "not_started",
  "in_progress",
  "blocked",
  "complete",
  "not_applicable",
]);
export const checklistPriority = pgEnum("planning_checklist_priority", ["low", "normal", "high", "critical"]);
export const checklistLinkKind = pgEnum("planning_checklist_link_kind", [
  "commitment",
  "decision",
  "payment_action",
  "reconciliation",
]);
export const reservePolicyKind = pgEnum("emergency_fund_policy_kind", ["cash", "cash-equivalent"]);

export const futureCashFlowPlan = pgTable(
  "future_cash_flow_plan",
  {
    ...planColumns(),
    kind: flowKind().notNull(),
    status: flowStatus().notNull(),
    name: text().notNull(),
    description: text(),
    planningCaseId: text(),
    currency: text().notNull(),
    notes: text(),
    counterparty: text(),
    changeability: changeability(),
    refundable: boolean(),
    importance: text(),
    confidence: decimal(),
    reversibility: reversibility(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
      name: "future_cash_flow_plan_fk",
    }).onDelete("cascade"),
    check("future_cash_flow_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
    check(
      "future_cash_flow_subtype_check",
      sql`
    (${table.kind} = 'commitment' and ${table.status} in ('active', 'cancelled')
      and ${table.changeability} is not null and ${table.refundable} is not null
      and num_nonnulls(${table.importance}, ${table.confidence}, ${table.reversibility}) = 0)
    or
    (${table.kind} = 'decision' and ${table.status} in ('considering', 'selected', 'declined')
      and ${table.reversibility} is not null
      and num_nonnulls(${table.counterparty}, ${table.changeability}, ${table.refundable}) = 0)
  `,
    ),
  ],
);

export const futureCashFlowLabel = pgTable(
  "future_cash_flow_label",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    label: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [futureCashFlowPlan.householdId, futureCashFlowPlan.planId],
      name: "future_cash_flow_label_fk",
    }).onDelete("cascade"),
  ],
);

export const futureCashFlowReference = pgTable(
  "future_cash_flow_reference",
  {
    ...planColumns(),
    kind: referenceKind().notNull(),
    ordinal: integer().notNull(),
    targetId: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.kind, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [futureCashFlowPlan.householdId, futureCashFlowPlan.planId],
      name: "future_cash_flow_reference_fk",
    }).onDelete("cascade"),
  ],
);

export const futureCashFlowGroup = pgTable(
  "future_cash_flow_group",
  {
    ...planColumns(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    name: text().notNull(),
    status: groupStatus().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.id] }),
    uniqueIndex("future_cash_flow_group_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [futureCashFlowPlan.householdId, futureCashFlowPlan.planId],
      name: "future_cash_flow_group_fk",
    }).onDelete("cascade"),
  ],
);

export const futureCashFlowGroupCost = pgTable(
  "future_cash_flow_group_cost",
  {
    ...planColumns(),
    groupId: text().notNull(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    name: text().notNull(),
    amount: decimal(),
    date: date(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.groupId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.groupId],
      foreignColumns: [futureCashFlowGroup.householdId, futureCashFlowGroup.planId, futureCashFlowGroup.id],
      name: "future_cash_flow_group_cost_fk",
    }).onDelete("cascade"),
  ],
);

export const futureCashFlowStage = pgTable(
  "future_cash_flow_stage",
  {
    ...planColumns(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    name: text(),
    accountId: uuid().notNull(),
    direction: stageDirection().notNull(),
    groupId: text(),
    expectedDate: date().notNull(),
    earliestDate: date(),
    latestDate: date(),
    expectedAmount: decimal().notNull(),
    minimumAmount: decimal(),
    maximumAmount: decimal(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.id] }),
    uniqueIndex("future_cash_flow_stage_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [futureCashFlowPlan.householdId, futureCashFlowPlan.planId],
      name: "future_cash_flow_stage_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
      name: "future_cash_flow_stage_account_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.planId, table.groupId],
      foreignColumns: [futureCashFlowGroup.householdId, futureCashFlowGroup.planId, futureCashFlowGroup.id],
      name: "future_cash_flow_stage_group_fk",
    }).onDelete("cascade"),
    check(
      "future_cash_flow_stage_amount_check",
      sql`
    ${table.expectedAmount} > 0 and
    ((${table.minimumAmount} is null and ${table.maximumAmount} is null) or
    (${table.minimumAmount} is not null and ${table.maximumAmount} is not null
      and ${table.minimumAmount} >= 0 and ${table.minimumAmount} <= ${table.expectedAmount}
      and ${table.maximumAmount} >= ${table.expectedAmount}))
  `,
    ),
  ],
);

export const futureCashFlowActual = pgTable(
  "future_cash_flow_actual",
  {
    ...planColumns(),
    stageId: text().notNull(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    date: date().notNull(),
    direction: actualDirection().notNull(),
    amount: decimal().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.stageId, table.ordinal] }),
    uniqueIndex("future_cash_flow_actual_id_uidx").on(table.householdId, table.planId, table.id),
    foreignKey({
      columns: [table.householdId, table.planId, table.stageId],
      foreignColumns: [futureCashFlowStage.householdId, futureCashFlowStage.planId, futureCashFlowStage.id],
      name: "future_cash_flow_actual_fk",
    }).onDelete("cascade"),
    check("future_cash_flow_actual_amount_check", sql`${table.amount} > 0`),
  ],
);

export const futureCashFlowBreakdown = pgTable(
  "future_cash_flow_breakdown",
  {
    ...planColumns(),
    stageId: text().notNull(),
    grossAmount: decimal().notNull(),
    taxAmount: decimal().notNull(),
    feeAmount: decimal().notNull(),
    netAmount: decimal().notNull(),
    sourceNotes: text(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.stageId] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.stageId],
      foreignColumns: [futureCashFlowStage.householdId, futureCashFlowStage.planId, futureCashFlowStage.id],
      name: "future_cash_flow_breakdown_fk",
    }).onDelete("cascade"),
  ],
);

export const futureCashFlowDeduction = pgTable(
  "future_cash_flow_deduction",
  {
    ...planColumns(),
    stageId: text().notNull(),
    ordinal: integer().notNull(),
    label: text().notNull(),
    amount: decimal().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.stageId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.stageId],
      foreignColumns: [
        futureCashFlowBreakdown.householdId,
        futureCashFlowBreakdown.planId,
        futureCashFlowBreakdown.stageId,
      ],
      name: "future_cash_flow_deduction_fk",
    }).onDelete("cascade"),
  ],
);

export const futureCashFlowLineage = pgTable(
  "future_cash_flow_lineage",
  {
    ...planColumns(),
    stageId: text().notNull(),
    ordinal: integer().notNull(),
    detail: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.stageId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.stageId],
      foreignColumns: [
        futureCashFlowBreakdown.householdId,
        futureCashFlowBreakdown.planId,
        futureCashFlowBreakdown.stageId,
      ],
      name: "future_cash_flow_lineage_fk",
    }).onDelete("cascade"),
  ],
);

export const planningCasePlan = pgTable(
  "planning_case_plan",
  {
    ...planColumns(),
    name: text().notNull(),
    description: text(),
    targetDate: date(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
      name: "planning_case_plan_fk",
    }).onDelete("cascade"),
  ],
);

export const planningCaseLabel = pgTable(
  "planning_case_label",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    label: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planningCasePlan.householdId, planningCasePlan.planId],
      name: "planning_case_label_fk",
    }).onDelete("cascade"),
  ],
);

export const planningChecklistItem = pgTable(
  "planning_checklist_item",
  {
    ...planColumns(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    title: text().notNull(),
    description: text(),
    category: text().notNull(),
    owner: text().notNull(),
    dueDate: date(),
    startsOn: date(),
    endsOn: date(),
    priority: checklistPriority().notNull(),
    notes: text(),
    externalLink: text(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.id] }),
    uniqueIndex("planning_checklist_item_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planningCasePlan.householdId, planningCasePlan.planId],
      name: "planning_checklist_item_fk",
    }).onDelete("cascade"),
    check(
      "planning_checklist_schedule_check",
      sql`
    (${table.startsOn} is null and ${table.endsOn} is null)
      or (${table.dueDate} is null and ${table.startsOn} is not null and ${table.endsOn} is not null
        and ${table.startsOn} <= ${table.endsOn})
  `,
    ),
  ],
);

export const planningChecklistDependency = pgTable(
  "planning_checklist_dependency",
  {
    ...planColumns(),
    itemId: text().notNull(),
    ordinal: integer().notNull(),
    targetId: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.itemId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.itemId],
      foreignColumns: [
        planningChecklistItem.householdId,
        planningChecklistItem.planId,
        planningChecklistItem.id,
      ],
      name: "planning_checklist_dependency_source_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.planId, table.targetId],
      foreignColumns: [
        planningChecklistItem.householdId,
        planningChecklistItem.planId,
        planningChecklistItem.id,
      ],
      name: "planning_checklist_dependency_target_fk",
    }).onDelete("cascade"),
  ],
);

export const planningChecklistLink = pgTable(
  "planning_checklist_link",
  {
    ...planColumns(),
    itemId: text().notNull(),
    ordinal: integer().notNull(),
    kind: checklistLinkKind().notNull(),
    recordId: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.itemId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.itemId],
      foreignColumns: [
        planningChecklistItem.householdId,
        planningChecklistItem.planId,
        planningChecklistItem.id,
      ],
      name: "planning_checklist_link_fk",
    }).onDelete("cascade"),
  ],
);

export const planningChecklistChange = pgTable(
  "planning_checklist_change",
  {
    ...planColumns(),
    itemId: text().notNull(),
    ordinal: integer().notNull(),
    status: checklistStatus().notNull(),
    changedAt: timestamp({ withTimezone: true, mode: "string" }).notNull(),
    changedBy: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.itemId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId, table.itemId],
      foreignColumns: [
        planningChecklistItem.householdId,
        planningChecklistItem.planId,
        planningChecklistItem.id,
      ],
      name: "planning_checklist_change_fk",
    }).onDelete("cascade"),
  ],
);

export const emergencyFundPlan = pgTable(
  "emergency_fund_plan",
  {
    ...planColumns(),
    seriesId: text().notNull(),
    name: text().notNull(),
    essentialMonthlyExpenditure: decimal().notNull(),
    annualIrregularEssentialCosts: decimal().notNull(),
    monthlyDebtPayments: decimal().notNull(),
    employmentMonthlyIncome: decimal().notNull(),
    monthlySideIncome: decimal().notNull(),
    accessNeedDays: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
      name: "emergency_fund_plan_fk",
    }).onDelete("cascade"),
  ],
);

export const emergencyFundMissingData = pgTable(
  "emergency_fund_missing_data",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    detail: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [emergencyFundPlan.householdId, emergencyFundPlan.planId],
      name: "emergency_fund_missing_data_fk",
    }).onDelete("cascade"),
  ],
);

export const emergencyFundCoverage = pgTable(
  "emergency_fund_coverage",
  {
    ...planColumns(),
    months: decimal().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.months] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [emergencyFundPlan.householdId, emergencyFundPlan.planId],
      name: "emergency_fund_coverage_fk",
    }).onDelete("cascade"),
    check("emergency_fund_coverage_months_check", sql`${table.months} > 0 and ${table.months} <= 120`),
  ],
);

export const emergencyFundAccountPolicy = pgTable(
  "emergency_fund_account_policy",
  {
    ...planColumns(),
    accountId: uuid().notNull(),
    ordinal: integer().notNull(),
    included: boolean().notNull(),
    kind: reservePolicyKind().notNull(),
    accessDelayDays: integer().notNull(),
    capitalRiskRate: decimal().notNull(),
    withdrawalFee: decimal().notNull(),
    protectionLimit: decimal(),
    protectionGroup: text(),
    protectionSourceUrl: text(),
    notes: text(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.accountId] }),
    uniqueIndex("emergency_fund_policy_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [emergencyFundPlan.householdId, emergencyFundPlan.planId],
      name: "emergency_fund_account_policy_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
      name: "emergency_fund_policy_account_fk",
    }).onDelete("cascade"),
    check(
      "emergency_fund_policy_protection_check",
      sql`${table.protectionLimit} is null or ${table.protectionSourceUrl} is not null`,
    ),
  ],
);

export const emergencyFundStressScenario = pgTable(
  "emergency_fund_stress_scenario",
  {
    ...planColumns(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    name: text().notNull(),
    durationMonths: integer().notNull(),
    employmentIncomeLossRate: decimal().notNull(),
    sideIncomeDelayMonths: integer().notNull(),
    unexpectedCost: decimal().notNull(),
    annualInflationRate: decimal().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [emergencyFundPlan.householdId, emergencyFundPlan.planId],
      name: "emergency_fund_stress_scenario_fk",
    }).onDelete("cascade"),
  ],
);

export const forecastAssumptionKind = pgEnum("forecast_assumption_kind", ["income", "expenditure"]);
export const forecastAssumptionSource = pgEnum("forecast_assumption_source", [
  "manual",
  "manual-take-home",
  "tax-derived",
]);
export const forecastAssumptionSetStatus = pgEnum("forecast_assumption_set_status", ["active", "superseded"]);
export const spendingBaselineSource = pgEnum("spending_baseline_source", ["manual", "reconciled"]);

export const forecastAssumptionSetPlan = pgTable(
  "forecast_assumption_set_plan",
  {
    ...planColumns(),
    seriesId: text().notNull(),
    name: text().notNull(),
    setVersion: integer().notNull(),
    status: forecastAssumptionSetStatus().notNull(),
    supersedesSetId: text(),
  },
  (table) => [
    primaryKey({ name: "forecast_assumption_set_pk", columns: [table.householdId, table.planId] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
      name: "forecast_assumption_set_fk",
    }).onDelete("cascade"),
    check("forecast_assumption_set_version_check", sql`${table.setVersion} > 0`),
  ],
);

export const forecastAssumption = pgTable(
  "forecast_assumption",
  {
    ...planColumns(),
    id: text().notNull(),
    ordinal: integer().notNull(),
    name: text().notNull(),
    kind: forecastAssumptionKind().notNull(),
    startDate: date().notNull(),
    endDate: date(),
    minimumChange: decimal().notNull(),
    expectedChange: decimal().notNull(),
    maximumChange: decimal().notNull(),
    currency: text().notNull(),
    confidence: decimal(),
    accountId: uuid(),
    sourceKind: forecastAssumptionSource().notNull(),
    taxYear: text(),
    calculationVersion: text(),
    ruleDatasetVersion: text(),
    sourceNotes: text(),
  },
  (table) => [
    primaryKey({ name: "forecast_assumption_pk", columns: [table.householdId, table.planId, table.id] }),
    uniqueIndex("forecast_assumption_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [forecastAssumptionSetPlan.householdId, forecastAssumptionSetPlan.planId],
      name: "forecast_assumption_set_parent_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.accountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
      name: "forecast_assumption_account_fk",
    }).onDelete("cascade"),
    check(
      "forecast_assumption_dates_check",
      sql`${table.endDate} is null or ${table.endDate} >= ${table.startDate}`,
    ),
    check(
      "forecast_assumption_range_check",
      sql`${table.minimumChange} <= ${table.expectedChange} and ${table.expectedChange} <= ${table.maximumChange}`,
    ),
    check("forecast_assumption_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
    check("forecast_assumption_confidence_check", sql`${table.confidence} between 0 and 1`),
    check(
      "forecast_assumption_income_account_check",
      sql`${table.kind} <> 'income' or ${table.accountId} is not null`,
    ),
    check(
      "forecast_assumption_take_home_check",
      sql`${table.sourceKind} <> 'manual-take-home' or ${table.kind} = 'income'`,
    ),
    check(
      "forecast_assumption_source_check",
      sql`
    num_nonnulls(${table.taxYear}, ${table.calculationVersion}, ${table.ruleDatasetVersion})
      = case when ${table.sourceKind} = 'tax-derived' then 3 else 0 end
  `,
    ),
  ],
);

export const forecastAssumptionOwner = pgTable(
  "forecast_assumption_owner",
  {
    ...planColumns(),
    assumptionId: text().notNull(),
    entityId: uuid().notNull(),
    ordinal: integer().notNull(),
    share: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "forecast_assumption_owner_pk",
      columns: [table.householdId, table.planId, table.assumptionId, table.entityId],
    }),
    uniqueIndex("forecast_assumption_owner_order_uidx").on(
      table.householdId,
      table.planId,
      table.assumptionId,
      table.ordinal,
    ),
    foreignKey({
      columns: [table.householdId, table.planId, table.assumptionId],
      foreignColumns: [forecastAssumption.householdId, forecastAssumption.planId, forecastAssumption.id],
      name: "forecast_assumption_owner_input_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.entityId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
      name: "forecast_assumption_owner_entity_fk",
    }).onDelete("cascade"),
    check("forecast_assumption_owner_share_check", sql`${table.share} > 0 and ${table.share} <= 1`),
  ],
);

export const spendingBaselinePlan = pgTable(
  "spending_baseline_plan",
  {
    ...planColumns(),
    seriesId: text().notNull(),
    effectiveDate: date().notNull(),
    annualEssentialSpending: decimal().notNull(),
    annualDiscretionarySpending: decimal().notNull(),
    annualDebtCashFlow: decimal().notNull(),
    currency: text().notNull(),
    sourceKind: spendingBaselineSource().notNull(),
    periodStartDate: date(),
    periodEndDate: date(),
    sourceNotes: text(),
  },
  (table) => [
    primaryKey({ name: "spending_baseline_plan_pk", columns: [table.householdId, table.planId] }),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
      name: "spending_baseline_plan_fk",
    }).onDelete("cascade"),
    check("spending_baseline_currency_check", sql`${table.currency} in ('GBP', 'USD', 'EUR')`),
    check(
      "spending_baseline_amounts_check",
      sql`
    ${table.annualEssentialSpending} >= 0 and ${table.annualDiscretionarySpending} >= 0 and ${table.annualDebtCashFlow} >= 0
  `,
    ),
    check(
      "spending_baseline_source_check",
      sql`
    num_nonnulls(${table.periodStartDate}, ${table.periodEndDate})
      = case when ${table.sourceKind} = 'reconciled' then 2 else 0 end
    and (${table.periodStartDate} <= ${table.periodEndDate} or ${table.periodStartDate} is null)
  `,
    ),
  ],
);

export const futureCashFlowOwner = pgTable(
  "future_cash_flow_owner",
  {
    ...planColumns(),
    entityId: uuid().notNull(),
    ordinal: integer().notNull(),
    share: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "future_cash_flow_owner_pk",
      columns: [table.householdId, table.planId, table.entityId],
    }),
    uniqueIndex("future_cash_flow_owner_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [futureCashFlowPlan.householdId, futureCashFlowPlan.planId],
      name: "future_cash_flow_owner_plan_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.entityId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
      name: "future_cash_flow_owner_entity_fk",
    }).onDelete("cascade"),
    check("future_cash_flow_owner_share_check", sql`${table.share} > 0 and ${table.share} <= 1`),
  ],
);

export const spendingBaselineOwner = pgTable(
  "spending_baseline_owner",
  {
    ...planColumns(),
    entityId: uuid().notNull(),
    ordinal: integer().notNull(),
    share: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "spending_baseline_owner_pk",
      columns: [table.householdId, table.planId, table.entityId],
    }),
    uniqueIndex("spending_baseline_owner_order_uidx").on(table.householdId, table.planId, table.ordinal),
    foreignKey({
      columns: [table.householdId, table.planId],
      foreignColumns: [spendingBaselinePlan.householdId, spendingBaselinePlan.planId],
      name: "spending_baseline_owner_plan_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.householdId, table.entityId],
      foreignColumns: [financialEntity.householdId, financialEntity.id],
      name: "spending_baseline_owner_entity_fk",
    }).onDelete("cascade"),
    check("spending_baseline_owner_share_check", sql`${table.share} > 0 and ${table.share} <= 1`),
  ],
);
