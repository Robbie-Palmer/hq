CREATE TYPE "public"."actual_cash_flow_direction" AS ENUM('payment', 'refund', 'receipt', 'return');--> statement-breakpoint
CREATE TYPE "public"."commitment_changeability" AS ENUM('fixed', 'variable');--> statement-breakpoint
CREATE TYPE "public"."planning_checklist_link_kind" AS ENUM('commitment', 'decision', 'payment_action', 'reconciliation');--> statement-breakpoint
CREATE TYPE "public"."planning_checklist_priority" AS ENUM('low', 'normal', 'high', 'critical');--> statement-breakpoint
CREATE TYPE "public"."planning_checklist_status" AS ENUM('not_started', 'in_progress', 'blocked', 'complete', 'not_applicable');--> statement-breakpoint
CREATE TYPE "public"."future_cash_flow_kind" AS ENUM('commitment', 'decision');--> statement-breakpoint
CREATE TYPE "public"."future_cash_flow_status" AS ENUM('active', 'cancelled', 'considering', 'selected', 'declined');--> statement-breakpoint
CREATE TYPE "public"."decision_group_status" AS ENUM('considering', 'committed');--> statement-breakpoint
CREATE TYPE "public"."future_cash_flow_reference_kind" AS ENUM('dependency', 'alternative');--> statement-breakpoint
CREATE TYPE "public"."emergency_fund_policy_kind" AS ENUM('cash', 'cash-equivalent');--> statement-breakpoint
CREATE TYPE "public"."decision_reversibility" AS ENUM('reversible', 'partly-reversible', 'irreversible');--> statement-breakpoint
CREATE TYPE "public"."future_cash_flow_direction" AS ENUM('payment', 'receipt');--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'future_cash_flow';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'planning_case';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'emergency_fund';--> statement-breakpoint
CREATE TABLE "emergency_fund_account_policy" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"included" boolean NOT NULL,
	"kind" "emergency_fund_policy_kind" NOT NULL,
	"access_delay_days" integer NOT NULL,
	"capital_risk_rate" numeric NOT NULL,
	"withdrawal_fee" numeric NOT NULL,
	"protection_limit" numeric,
	"protection_group" text,
	"protection_source_url" text,
	"notes" text,
	CONSTRAINT "emergency_fund_account_policy_household_id_plan_id_account_id_pk" PRIMARY KEY("household_id","plan_id","account_id"),
	CONSTRAINT "emergency_fund_policy_protection_check" CHECK ("emergency_fund_account_policy"."protection_limit" is null or "emergency_fund_account_policy"."protection_source_url" is not null)
);
--> statement-breakpoint
CREATE TABLE "emergency_fund_coverage" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"months" numeric NOT NULL,
	CONSTRAINT "emergency_fund_coverage_household_id_plan_id_months_pk" PRIMARY KEY("household_id","plan_id","months"),
	CONSTRAINT "emergency_fund_coverage_months_check" CHECK ("emergency_fund_coverage"."months" > 0 and "emergency_fund_coverage"."months" <= 120)
);
--> statement-breakpoint
CREATE TABLE "emergency_fund_missing_data" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"detail" text NOT NULL,
	CONSTRAINT "emergency_fund_missing_data_household_id_plan_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "emergency_fund_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"series_id" text NOT NULL,
	"name" text NOT NULL,
	"essential_monthly_expenditure" numeric NOT NULL,
	"annual_irregular_essential_costs" numeric NOT NULL,
	"monthly_debt_payments" numeric NOT NULL,
	"employment_monthly_income" numeric NOT NULL,
	"monthly_side_income" numeric NOT NULL,
	"access_need_days" integer NOT NULL,
	CONSTRAINT "emergency_fund_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "emergency_fund_stress_scenario" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text NOT NULL,
	"duration_months" integer NOT NULL,
	"employment_income_loss_rate" numeric NOT NULL,
	"side_income_delay_months" integer NOT NULL,
	"unexpected_cost" numeric NOT NULL,
	"annual_inflation_rate" numeric NOT NULL,
	CONSTRAINT "emergency_fund_stress_scenario_household_id_plan_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_actual" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"stage_id" text NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"date" date NOT NULL,
	"direction" "actual_cash_flow_direction" NOT NULL,
	"amount" numeric NOT NULL,
	CONSTRAINT "future_cash_flow_actual_household_id_plan_id_stage_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","stage_id","ordinal"),
	CONSTRAINT "future_cash_flow_actual_amount_check" CHECK ("future_cash_flow_actual"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_breakdown" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"stage_id" text NOT NULL,
	"gross_amount" numeric NOT NULL,
	"tax_amount" numeric NOT NULL,
	"fee_amount" numeric NOT NULL,
	"net_amount" numeric NOT NULL,
	"source_notes" text,
	CONSTRAINT "future_cash_flow_breakdown_household_id_plan_id_stage_id_pk" PRIMARY KEY("household_id","plan_id","stage_id")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_deduction" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"stage_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"label" text NOT NULL,
	"amount" numeric NOT NULL,
	CONSTRAINT "future_cash_flow_deduction_household_id_plan_id_stage_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","stage_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_group" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text NOT NULL,
	"status" "decision_group_status" NOT NULL,
	CONSTRAINT "future_cash_flow_group_household_id_plan_id_id_pk" PRIMARY KEY("household_id","plan_id","id")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_group_cost" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"group_id" text NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text NOT NULL,
	"amount" numeric,
	"date" date,
	CONSTRAINT "future_cash_flow_group_cost_household_id_plan_id_group_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","group_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_label" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"label" text NOT NULL,
	CONSTRAINT "future_cash_flow_label_household_id_plan_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_lineage" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"stage_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"detail" text NOT NULL,
	CONSTRAINT "future_cash_flow_lineage_household_id_plan_id_stage_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","stage_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" "future_cash_flow_kind" NOT NULL,
	"status" "future_cash_flow_status" NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"planning_case_id" text,
	"currency" text NOT NULL,
	"notes" text,
	"counterparty" text,
	"changeability" "commitment_changeability",
	"refundable" boolean,
	"importance" text,
	"confidence" numeric,
	"reversibility" "decision_reversibility",
	CONSTRAINT "future_cash_flow_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "future_cash_flow_currency_check" CHECK ("future_cash_flow_plan"."currency" in ('GBP', 'USD', 'EUR')),
	CONSTRAINT "future_cash_flow_subtype_check" CHECK (
    ("future_cash_flow_plan"."kind" = 'commitment' and "future_cash_flow_plan"."status" in ('active', 'cancelled')
      and "future_cash_flow_plan"."changeability" is not null and "future_cash_flow_plan"."refundable" is not null
      and num_nonnulls("future_cash_flow_plan"."importance", "future_cash_flow_plan"."confidence", "future_cash_flow_plan"."reversibility") = 0)
    or
    ("future_cash_flow_plan"."kind" = 'decision' and "future_cash_flow_plan"."status" in ('considering', 'selected', 'declined')
      and "future_cash_flow_plan"."reversibility" is not null
      and num_nonnulls("future_cash_flow_plan"."counterparty", "future_cash_flow_plan"."changeability", "future_cash_flow_plan"."refundable") = 0)
  )
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_reference" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" "future_cash_flow_reference_kind" NOT NULL,
	"ordinal" integer NOT NULL,
	"target_id" text NOT NULL,
	CONSTRAINT "future_cash_flow_reference_household_id_plan_id_kind_ordinal_pk" PRIMARY KEY("household_id","plan_id","kind","ordinal")
);
--> statement-breakpoint
CREATE TABLE "future_cash_flow_stage" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text,
	"account_id" uuid NOT NULL,
	"direction" "future_cash_flow_direction" NOT NULL,
	"group_id" text,
	"expected_date" date NOT NULL,
	"earliest_date" date,
	"latest_date" date,
	"expected_amount" numeric NOT NULL,
	"minimum_amount" numeric,
	"maximum_amount" numeric,
	CONSTRAINT "future_cash_flow_stage_household_id_plan_id_id_pk" PRIMARY KEY("household_id","plan_id","id"),
	CONSTRAINT "future_cash_flow_stage_amount_check" CHECK (
    "future_cash_flow_stage"."expected_amount" > 0 and
    (("future_cash_flow_stage"."minimum_amount" is null and "future_cash_flow_stage"."maximum_amount" is null) or
    ("future_cash_flow_stage"."minimum_amount" >= 0 and "future_cash_flow_stage"."minimum_amount" <= "future_cash_flow_stage"."expected_amount"
      and "future_cash_flow_stage"."maximum_amount" >= "future_cash_flow_stage"."expected_amount"))
  )
);
--> statement-breakpoint
CREATE TABLE "planning_case_label" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"label" text NOT NULL,
	CONSTRAINT "planning_case_label_household_id_plan_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "planning_case_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"target_date" date,
	CONSTRAINT "planning_case_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "planning_checklist_change" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"status" "planning_checklist_status" NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"changed_by" text NOT NULL,
	CONSTRAINT "planning_checklist_change_household_id_plan_id_item_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","item_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "planning_checklist_dependency" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"target_id" text NOT NULL,
	CONSTRAINT "planning_checklist_dependency_household_id_plan_id_item_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","item_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "planning_checklist_item" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"category" text NOT NULL,
	"owner" text NOT NULL,
	"due_date" date,
	"starts_on" date,
	"ends_on" date,
	"priority" "planning_checklist_priority" NOT NULL,
	"notes" text,
	"external_link" text,
	CONSTRAINT "planning_checklist_item_household_id_plan_id_id_pk" PRIMARY KEY("household_id","plan_id","id"),
	CONSTRAINT "planning_checklist_schedule_check" CHECK (
    ("planning_checklist_item"."starts_on" is null and "planning_checklist_item"."ends_on" is null)
      or ("planning_checklist_item"."due_date" is null and "planning_checklist_item"."starts_on" is not null and "planning_checklist_item"."ends_on" is not null
        and "planning_checklist_item"."starts_on" <= "planning_checklist_item"."ends_on")
  )
);
--> statement-breakpoint
CREATE TABLE "planning_checklist_link" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" "planning_checklist_link_kind" NOT NULL,
	"record_id" text NOT NULL,
	CONSTRAINT "planning_checklist_link_household_id_plan_id_item_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","item_id","ordinal")
);
--> statement-breakpoint
ALTER TABLE "emergency_fund_account_policy" ADD CONSTRAINT "emergency_fund_account_policy_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."emergency_fund_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_fund_account_policy" ADD CONSTRAINT "emergency_fund_policy_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_fund_coverage" ADD CONSTRAINT "emergency_fund_coverage_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."emergency_fund_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_fund_missing_data" ADD CONSTRAINT "emergency_fund_missing_data_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."emergency_fund_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_fund_plan" ADD CONSTRAINT "emergency_fund_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_fund_stress_scenario" ADD CONSTRAINT "emergency_fund_stress_scenario_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."emergency_fund_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_actual" ADD CONSTRAINT "future_cash_flow_actual_fk" FOREIGN KEY ("household_id","plan_id","stage_id") REFERENCES "public"."future_cash_flow_stage"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_breakdown" ADD CONSTRAINT "future_cash_flow_breakdown_fk" FOREIGN KEY ("household_id","plan_id","stage_id") REFERENCES "public"."future_cash_flow_stage"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_deduction" ADD CONSTRAINT "future_cash_flow_deduction_fk" FOREIGN KEY ("household_id","plan_id","stage_id") REFERENCES "public"."future_cash_flow_breakdown"("household_id","plan_id","stage_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_group" ADD CONSTRAINT "future_cash_flow_group_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."future_cash_flow_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_group_cost" ADD CONSTRAINT "future_cash_flow_group_cost_fk" FOREIGN KEY ("household_id","plan_id","group_id") REFERENCES "public"."future_cash_flow_group"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_label" ADD CONSTRAINT "future_cash_flow_label_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."future_cash_flow_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_lineage" ADD CONSTRAINT "future_cash_flow_lineage_fk" FOREIGN KEY ("household_id","plan_id","stage_id") REFERENCES "public"."future_cash_flow_breakdown"("household_id","plan_id","stage_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_plan" ADD CONSTRAINT "future_cash_flow_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_reference" ADD CONSTRAINT "future_cash_flow_reference_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."future_cash_flow_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_stage" ADD CONSTRAINT "future_cash_flow_stage_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."future_cash_flow_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_stage" ADD CONSTRAINT "future_cash_flow_stage_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_stage" ADD CONSTRAINT "future_cash_flow_stage_group_fk" FOREIGN KEY ("household_id","plan_id","group_id") REFERENCES "public"."future_cash_flow_group"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_case_label" ADD CONSTRAINT "planning_case_label_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."planning_case_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_case_plan" ADD CONSTRAINT "planning_case_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_checklist_change" ADD CONSTRAINT "planning_checklist_change_fk" FOREIGN KEY ("household_id","plan_id","item_id") REFERENCES "public"."planning_checklist_item"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_checklist_dependency" ADD CONSTRAINT "planning_checklist_dependency_source_fk" FOREIGN KEY ("household_id","plan_id","item_id") REFERENCES "public"."planning_checklist_item"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_checklist_dependency" ADD CONSTRAINT "planning_checklist_dependency_target_fk" FOREIGN KEY ("household_id","plan_id","target_id") REFERENCES "public"."planning_checklist_item"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_checklist_item" ADD CONSTRAINT "planning_checklist_item_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."planning_case_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_checklist_link" ADD CONSTRAINT "planning_checklist_link_fk" FOREIGN KEY ("household_id","plan_id","item_id") REFERENCES "public"."planning_checklist_item"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "emergency_fund_policy_order_uidx" ON "emergency_fund_account_policy" USING btree ("household_id","plan_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "future_cash_flow_actual_id_uidx" ON "future_cash_flow_actual" USING btree ("household_id","plan_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "future_cash_flow_group_order_uidx" ON "future_cash_flow_group" USING btree ("household_id","plan_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "future_cash_flow_stage_order_uidx" ON "future_cash_flow_stage" USING btree ("household_id","plan_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "planning_checklist_item_order_uidx" ON "planning_checklist_item" USING btree ("household_id","plan_id","ordinal");