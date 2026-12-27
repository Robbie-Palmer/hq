CREATE TYPE "public"."adopted_forecast_action_cadence" AS ENUM('once', 'monthly');--> statement-breakpoint
CREATE TYPE "public"."adopted_forecast_action_kind" AS ENUM('saving', 'transfer', 'payment', 'receipt');--> statement-breakpoint
CREATE TYPE "public"."adopted_forecast_assumption_kind" AS ENUM('income', 'expenditure');--> statement-breakpoint
CREATE TYPE "public"."adopted_forecast_reference_kind" AS ENUM('selected', 'undecided', 'case', 'commitment');--> statement-breakpoint
CREATE TYPE "public"."mortgage_scenario_repayment_type" AS ENUM('repayment', 'interest-only');--> statement-breakpoint
CREATE TYPE "public"."saved_financial_decision_kind" AS ENUM('tracked', 'adopted-forecast', 'mortgage');--> statement-breakpoint
CREATE TYPE "public"."tracked_decision_divergence_kind" AS ENUM('changed-assumption', 'changed-reality');--> statement-breakpoint
CREATE TYPE "public"."tracked_decision_lineage_kind" AS ENUM('financial-fact', 'rate', 'tax-rule', 'assumption');--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'financial_decision';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'mortgage_scenario';--> statement-breakpoint
CREATE TABLE "adopted_forecast_action" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"source_decision_id" text NOT NULL,
	"source_stage_id" text NOT NULL,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"account_name" text NOT NULL,
	"currency" text NOT NULL,
	"date" date NOT NULL,
	"cadence" "adopted_forecast_action_cadence" NOT NULL,
	"kind" "adopted_forecast_action_kind" NOT NULL,
	"amount" numeric NOT NULL,
	CONSTRAINT "adopted_forecast_action_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_forecast_assumption_id" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"parent_ordinal" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" "adopted_forecast_assumption_kind" NOT NULL,
	"assumption_id" text NOT NULL,
	CONSTRAINT "adopted_forecast_assumption_id_pk" PRIMARY KEY("household_id","plan_id","parent_ordinal","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_assumption_set" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"series_id" text NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "adopted_assumption_set_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_balance_checkpoint" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"date" date NOT NULL,
	CONSTRAINT "adopted_balance_checkpoint_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_checkpoint_account" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"parent_ordinal" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"currency" text NOT NULL,
	"expected_balance" numeric NOT NULL,
	CONSTRAINT "adopted_checkpoint_account_pk" PRIMARY KEY("household_id","plan_id","parent_ordinal","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_forecast_rate" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"annual_rate" numeric NOT NULL,
	"effective_date" date NOT NULL,
	CONSTRAINT "adopted_forecast_rate_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_forecast_reference" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" "adopted_forecast_reference_kind" NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"planning_case_id" text,
	CONSTRAINT "adopted_forecast_reference_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_forecast_review" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"decision_id" text NOT NULL,
	"reason" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	CONSTRAINT "adopted_forecast_review_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "adopted_source_balance" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"currency" text NOT NULL,
	"date" date NOT NULL,
	"balance" numeric NOT NULL,
	CONSTRAINT "adopted_source_balance_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "decision_assumption_change" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"parent_ordinal" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"label" text NOT NULL,
	"previous_value" text NOT NULL,
	"revised_value" text NOT NULL,
	CONSTRAINT "decision_assumption_change_pk" PRIMARY KEY("household_id","plan_id","parent_ordinal","ordinal")
);
--> statement-breakpoint
CREATE TABLE "decision_checkpoint" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"label" text NOT NULL,
	"currency" text NOT NULL,
	"due_date" date NOT NULL,
	"expected_amount" numeric NOT NULL,
	CONSTRAINT "decision_checkpoint_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "decision_divergence" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"parent_ordinal" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" "tracked_decision_divergence_kind" NOT NULL,
	"label" text NOT NULL,
	"impact_amount" numeric NOT NULL,
	CONSTRAINT "decision_divergence_pk" PRIMARY KEY("household_id","plan_id","parent_ordinal","ordinal")
);
--> statement-breakpoint
CREATE TABLE "decision_interpretation" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"reason" text NOT NULL,
	"revised_rationale" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "decision_interpretation_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "decision_lineage" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"label" text NOT NULL,
	"value" text NOT NULL,
	"source" text NOT NULL,
	"version" text,
	"kind" "tracked_decision_lineage_kind" NOT NULL,
	"valid_at" date NOT NULL,
	CONSTRAINT "decision_lineage_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "decision_observation" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"checkpoint_id" text NOT NULL,
	"note" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"actual_amount" numeric NOT NULL,
	CONSTRAINT "decision_observation_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "financial_decision_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" "saved_financial_decision_kind" NOT NULL,
	"title" text,
	"question" text,
	"selected_scenario_id" text,
	"selected_scenario_label" text,
	"rationale" text,
	"action" text,
	"calculation_version" text,
	"scenario_id" text,
	"emergency_fund_plan_id" text,
	"decision_date" date,
	"recorded_at" date,
	"captured_at" timestamp with time zone,
	"adopted_at" timestamp with time zone,
	"coverage_months" numeric,
	CONSTRAINT "financial_decision_plan_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "financial_decision_subtype_check" CHECK ((
    "financial_decision_plan"."kind" = 'tracked' and num_nonnulls("financial_decision_plan"."question", "financial_decision_plan"."selected_scenario_id", "financial_decision_plan"."selected_scenario_label", "financial_decision_plan"."rationale", "financial_decision_plan"."action", "financial_decision_plan"."calculation_version", "financial_decision_plan"."decision_date", "financial_decision_plan"."captured_at") = 8
  ) or (
    "financial_decision_plan"."kind" = 'adopted-forecast' and num_nonnulls("financial_decision_plan"."title", "financial_decision_plan"."adopted_at", "financial_decision_plan"."calculation_version") = 3
  ) or (
    "financial_decision_plan"."kind" = 'mortgage' and num_nonnulls("financial_decision_plan"."title", "financial_decision_plan"."scenario_id", "financial_decision_plan"."recorded_at") = 3
  ))
);
--> statement-breakpoint
CREATE TABLE "mortgage_scenario_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"decision_record_id" text,
	"created_at" date NOT NULL,
	"snapshot_date" date,
	"mortgage_account_id" uuid,
	"property_account_id" uuid,
	"purchase_price" numeric NOT NULL,
	"available_funds" numeric NOT NULL,
	"deposit_amount" numeric NOT NULL,
	"initial_annual_rate" numeric NOT NULL,
	"follow_on_annual_rate" numeric NOT NULL,
	"refinance_fee" numeric NOT NULL,
	"purchase_fees" numeric NOT NULL,
	"taxes" numeric NOT NULL,
	"transaction_costs" numeric NOT NULL,
	"monthly_overpayment" numeric NOT NULL,
	"overpayment_allowance" numeric NOT NULL,
	"overpayment_charge_rate" numeric NOT NULL,
	"accrual_start_date" date,
	"first_payment_date" date NOT NULL,
	"fixed_period_end" date,
	"term_months" integer NOT NULL,
	"repayment_type" "mortgage_scenario_repayment_type" NOT NULL,
	CONSTRAINT "mortgage_scenario_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
ALTER TABLE "adopted_forecast_action" ADD CONSTRAINT "adopted_forecast_action_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_forecast_assumption_id" ADD CONSTRAINT "adopted_forecast_assumption_id_parent_fk" FOREIGN KEY ("household_id","plan_id","parent_ordinal") REFERENCES "public"."adopted_assumption_set"("household_id","plan_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_assumption_set" ADD CONSTRAINT "adopted_assumption_set_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_balance_checkpoint" ADD CONSTRAINT "adopted_balance_checkpoint_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_checkpoint_account" ADD CONSTRAINT "adopted_checkpoint_account_parent_fk" FOREIGN KEY ("household_id","plan_id","parent_ordinal") REFERENCES "public"."adopted_balance_checkpoint"("household_id","plan_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_forecast_rate" ADD CONSTRAINT "adopted_forecast_rate_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_forecast_reference" ADD CONSTRAINT "adopted_forecast_reference_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_forecast_review" ADD CONSTRAINT "adopted_forecast_review_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adopted_source_balance" ADD CONSTRAINT "adopted_source_balance_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_assumption_change" ADD CONSTRAINT "decision_assumption_change_parent_fk" FOREIGN KEY ("household_id","plan_id","parent_ordinal") REFERENCES "public"."decision_interpretation"("household_id","plan_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_checkpoint" ADD CONSTRAINT "decision_checkpoint_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_divergence" ADD CONSTRAINT "decision_divergence_parent_fk" FOREIGN KEY ("household_id","plan_id","parent_ordinal") REFERENCES "public"."decision_observation"("household_id","plan_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_interpretation" ADD CONSTRAINT "decision_interpretation_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_lineage" ADD CONSTRAINT "decision_lineage_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_observation" ADD CONSTRAINT "decision_observation_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."financial_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_decision_plan" ADD CONSTRAINT "financial_decision_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mortgage_scenario_plan" ADD CONSTRAINT "mortgage_scenario_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mortgage_scenario_plan" ADD CONSTRAINT "mortgage_scenario_mortgage_account_fk" FOREIGN KEY ("household_id","mortgage_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mortgage_scenario_plan" ADD CONSTRAINT "mortgage_scenario_property_account_fk" FOREIGN KEY ("household_id","property_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;