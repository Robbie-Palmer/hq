import { sql } from "drizzle-orm";
import {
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
  uuid,
} from "drizzle-orm/pg-core";
import { financialAccount, planRecord } from "./project-schema";

const planColumns = () => ({ householdId: uuid().notNull(), planId: uuid().notNull() });
const decimal = () => numeric({ mode: "number" });
const stamp = () => timestamp({ withTimezone: true });

export const savedDecisionKind = pgEnum("saved_financial_decision_kind", [
  "tracked",
  "adopted-forecast",
  "mortgage",
]);
export const adoptedReferenceKind = pgEnum("adopted_forecast_reference_kind", [
  "selected",
  "undecided",
  "case",
  "commitment",
]);
export const adoptedAssumptionKind = pgEnum("adopted_forecast_assumption_kind", ["income", "expenditure"]);
export const trackedLineageKind = pgEnum("tracked_decision_lineage_kind", [
  "financial-fact",
  "rate",
  "tax-rule",
  "assumption",
]);
export const trackedDivergenceKind = pgEnum("tracked_decision_divergence_kind", [
  "changed-assumption",
  "changed-reality",
]);
export const adoptedActionKind = pgEnum("adopted_forecast_action_kind", [
  "saving",
  "transfer",
  "payment",
  "receipt",
]);
export const adoptedActionCadence = pgEnum("adopted_forecast_action_cadence", ["once", "monthly"]);
export const mortgageRepaymentType = pgEnum("mortgage_scenario_repayment_type", [
  "repayment",
  "interest-only",
]);

export const financialDecisionPlan = pgTable(
  "financial_decision_plan",
  {
    ...planColumns(),
    kind: savedDecisionKind().notNull(),
    title: text(),
    question: text(),
    selectedScenarioId: text(),
    selectedScenarioLabel: text(),
    rationale: text(),
    action: text(),
    calculationVersion: text(),
    scenarioId: text(),
    emergencyFundPlanId: text(),
    decisionDate: date(),
    recordedAt: date(),
    capturedAt: stamp(),
    adoptedAt: stamp(),
    coverageMonths: decimal(),
    fiTarget: decimal(),
    fiThrough: date(),
    fiExpectedDate: date(),
  },
  (table) => [
    primaryKey({ name: "financial_decision_plan_pk", columns: [table.householdId, table.planId] }),
    foreignKey({
      name: "financial_decision_plan_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
    check(
      "adopted_fi_projection_check",
      sql`(
        ${table.fiThrough} is null and ${table.fiTarget} is null and ${table.fiExpectedDate} is null
      ) or (
        ${table.kind} = 'adopted-forecast' and ${table.fiThrough} is not null
        and (${table.fiTarget} is null or ${table.fiTarget} > 0)
        and (${table.fiExpectedDate} is null or (
          ${table.fiTarget} is not null and ${table.fiExpectedDate} <= ${table.fiThrough}
        ))
      )`,
    ),
    check(
      "financial_decision_subtype_check",
      sql`(
    ${table.kind} = 'tracked' and num_nonnulls(${table.question}, ${table.selectedScenarioId}, ${table.selectedScenarioLabel}, ${table.rationale}, ${table.action}, ${table.calculationVersion}, ${table.decisionDate}, ${table.capturedAt}) = 8
  ) or (
    ${table.kind} = 'adopted-forecast' and num_nonnulls(${table.title}, ${table.adoptedAt}, ${table.calculationVersion}) = 3
  ) or (
    ${table.kind} = 'mortgage' and num_nonnulls(${table.title}, ${table.scenarioId}, ${table.recordedAt}) = 3
  )`,
    ),
  ],
);

export const decisionLineage = pgTable(
  "decision_lineage",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    label: text().notNull(),
    value: text().notNull(),
    source: text().notNull(),
    version: text(),
    kind: trackedLineageKind().notNull(),
    validAt: date().notNull(),
  },
  (table) => [
    primaryKey({ name: "decision_lineage_pk", columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      name: "decision_lineage_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const decisionCheckpoint = pgTable(
  "decision_checkpoint",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    label: text().notNull(),
    currency: text().notNull(),
    dueDate: date().notNull(),
    expectedAmount: decimal().notNull(),
  },
  (table) => [
    primaryKey({ name: "decision_checkpoint_pk", columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      name: "decision_checkpoint_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const decisionObservation = pgTable(
  "decision_observation",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    checkpointId: text().notNull(),
    note: text().notNull(),
    observedAt: stamp().notNull(),
    actualAmount: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "decision_observation_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "decision_observation_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const decisionInterpretation = pgTable(
  "decision_interpretation",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    reason: text().notNull(),
    revisedRationale: text().notNull(),
    createdAt: stamp().notNull(),
  },
  (table) => [
    primaryKey({
      name: "decision_interpretation_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "decision_interpretation_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedReference = pgTable(
  "adopted_forecast_reference",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    kind: adoptedReferenceKind().notNull(),
    id: text().notNull(),
    name: text().notNull(),
    planningCaseId: text(),
  },
  (table) => [
    primaryKey({
      name: "adopted_forecast_reference_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_forecast_reference_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedSourceBalance = pgTable(
  "adopted_source_balance",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    accountId: text().notNull(),
    accountName: text().notNull(),
    currency: text().notNull(),
    date: date().notNull(),
    balance: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_source_balance_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_source_balance_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedAssumptionSet = pgTable(
  "adopted_assumption_set",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    seriesId: text().notNull(),
    name: text().notNull(),
    version: integer().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_assumption_set_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_assumption_set_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedRate = pgTable(
  "adopted_forecast_rate",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    accountId: text().notNull(),
    accountName: text().notNull(),
    annualRate: decimal().notNull(),
    effectiveDate: date().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_forecast_rate_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_forecast_rate_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedAction = pgTable(
  "adopted_forecast_action",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    sourceDecisionId: text().notNull(),
    sourceStageId: text().notNull(),
    accountId: text().notNull(),
    name: text().notNull(),
    accountName: text().notNull(),
    currency: text().notNull(),
    date: date().notNull(),
    cadence: adoptedActionCadence().notNull(),
    kind: adoptedActionKind().notNull(),
    amount: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_forecast_action_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_forecast_action_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedBalanceCheckpoint = pgTable(
  "adopted_balance_checkpoint",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    date: date().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_balance_checkpoint_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_balance_checkpoint_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const adoptedReview = pgTable(
  "adopted_forecast_review",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    id: text().notNull(),
    decisionId: text().notNull(),
    reason: text().notNull(),
    requestedAt: stamp().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_forecast_review_pk",
      columns: [table.householdId, table.planId, table.ordinal],
    }),
    foreignKey({
      name: "adopted_forecast_review_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [financialDecisionPlan.householdId, financialDecisionPlan.planId],
    }).onDelete("cascade"),
  ],
);

export const decisionDivergence = pgTable(
  "decision_divergence",
  {
    ...planColumns(),
    parentOrdinal: integer().notNull(),
    ordinal: integer().notNull(),
    kind: trackedDivergenceKind().notNull(),
    label: text().notNull(),
    impactAmount: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "decision_divergence_pk",
      columns: [table.householdId, table.planId, table.parentOrdinal, table.ordinal],
    }),
    foreignKey({
      name: "decision_divergence_parent_fk",
      columns: [table.householdId, table.planId, table.parentOrdinal],
      foreignColumns: [
        decisionObservation.householdId,
        decisionObservation.planId,
        decisionObservation.ordinal,
      ],
    }).onDelete("cascade"),
  ],
);

export const decisionAssumptionChange = pgTable(
  "decision_assumption_change",
  {
    ...planColumns(),
    parentOrdinal: integer().notNull(),
    ordinal: integer().notNull(),
    label: text().notNull(),
    previousValue: text().notNull(),
    revisedValue: text().notNull(),
  },
  (table) => [
    primaryKey({
      name: "decision_assumption_change_pk",
      columns: [table.householdId, table.planId, table.parentOrdinal, table.ordinal],
    }),
    foreignKey({
      name: "decision_assumption_change_parent_fk",
      columns: [table.householdId, table.planId, table.parentOrdinal],
      foreignColumns: [
        decisionInterpretation.householdId,
        decisionInterpretation.planId,
        decisionInterpretation.ordinal,
      ],
    }).onDelete("cascade"),
  ],
);

export const adoptedAssumptionId = pgTable(
  "adopted_forecast_assumption_id",
  {
    ...planColumns(),
    parentOrdinal: integer().notNull(),
    ordinal: integer().notNull(),
    kind: adoptedAssumptionKind().notNull(),
    assumptionId: text().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_forecast_assumption_id_pk",
      columns: [table.householdId, table.planId, table.parentOrdinal, table.ordinal],
    }),
    foreignKey({
      name: "adopted_forecast_assumption_id_parent_fk",
      columns: [table.householdId, table.planId, table.parentOrdinal],
      foreignColumns: [
        adoptedAssumptionSet.householdId,
        adoptedAssumptionSet.planId,
        adoptedAssumptionSet.ordinal,
      ],
    }).onDelete("cascade"),
  ],
);

export const adoptedBalanceCheckpointAccount = pgTable(
  "adopted_checkpoint_account",
  {
    ...planColumns(),
    parentOrdinal: integer().notNull(),
    ordinal: integer().notNull(),
    accountId: text().notNull(),
    accountName: text().notNull(),
    currency: text().notNull(),
    expectedBalance: decimal().notNull(),
  },
  (table) => [
    primaryKey({
      name: "adopted_checkpoint_account_pk",
      columns: [table.householdId, table.planId, table.parentOrdinal, table.ordinal],
    }),
    foreignKey({
      name: "adopted_checkpoint_account_parent_fk",
      columns: [table.householdId, table.planId, table.parentOrdinal],
      foreignColumns: [
        adoptedBalanceCheckpoint.householdId,
        adoptedBalanceCheckpoint.planId,
        adoptedBalanceCheckpoint.ordinal,
      ],
    }).onDelete("cascade"),
  ],
);

export const mortgageScenarioPlan = pgTable(
  "mortgage_scenario_plan",
  {
    ...planColumns(),
    name: text().notNull(),
    decisionRecordId: text(),
    createdAt: date().notNull(),
    snapshotDate: date(),
    mortgageAccountId: uuid(),
    propertyAccountId: uuid(),
    purchasePrice: decimal().notNull(),
    availableFunds: decimal().notNull(),
    depositAmount: decimal().notNull(),
    initialAnnualRate: decimal().notNull(),
    followOnAnnualRate: decimal().notNull(),
    refinanceFee: decimal().notNull(),
    purchaseFees: decimal().notNull(),
    taxes: decimal().notNull(),
    transactionCosts: decimal().notNull(),
    monthlyOverpayment: decimal().notNull(),
    overpaymentAllowance: decimal().notNull(),
    overpaymentChargeRate: decimal().notNull(),
    accrualStartDate: date(),
    firstPaymentDate: date().notNull(),
    fixedPeriodEnd: date(),
    termMonths: integer().notNull(),
    repaymentType: mortgageRepaymentType().notNull(),
  },
  (table) => [
    primaryKey({ name: "mortgage_scenario_plan_pk", columns: [table.householdId, table.planId] }),
    foreignKey({
      name: "mortgage_scenario_plan_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [planRecord.householdId, planRecord.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mortgage_scenario_mortgage_account_fk",
      columns: [table.householdId, table.mortgageAccountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mortgage_scenario_property_account_fk",
      columns: [table.householdId, table.propertyAccountId],
      foreignColumns: [financialAccount.householdId, financialAccount.id],
    }).onDelete("cascade"),
  ],
);

export const mortgageScenarioRateChange = pgTable(
  "mortgage_scenario_rate_change",
  {
    ...planColumns(),
    ordinal: integer().notNull(),
    date: date().notNull(),
    rate: decimal().notNull(),
  },
  (table) => [
    primaryKey({ name: "mortgage_scenario_rate_change_pk", columns: [table.householdId, table.planId, table.ordinal] }),
    foreignKey({
      name: "mortgage_scenario_rate_change_parent_fk",
      columns: [table.householdId, table.planId],
      foreignColumns: [mortgageScenarioPlan.householdId, mortgageScenarioPlan.planId],
    }).onDelete("cascade"),
    check("mortgage_scenario_rate_change_value_check", sql`${table.ordinal} >= 0 and ${table.rate} between 0 and 1`),
  ],
);
