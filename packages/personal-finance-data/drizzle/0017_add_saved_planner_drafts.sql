ALTER TYPE "public"."plan_record_kind" ADD VALUE 'growth_draft';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'retirement_draft';--> statement-breakpoint
CREATE TABLE "growth_draft_account" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"account_id" uuid NOT NULL,
	CONSTRAINT "growth_draft_account_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "growth_draft_flow" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"role" text NOT NULL,
	"id" text NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric NOT NULL,
	"start_date" text NOT NULL,
	"frequency" text NOT NULL,
	"end_date" text,
	"source" text,
	"dedupe_key" text,
	CONSTRAINT "growth_draft_flow_pk" PRIMARY KEY("household_id","plan_id","role")
);
--> statement-breakpoint
CREATE TABLE "growth_draft_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"draft_id" text NOT NULL,
	"name" text NOT NULL,
	"start_date" text NOT NULL,
	"horizon_months" numeric NOT NULL,
	"principal" numeric NOT NULL,
	"contribution_timing" text NOT NULL,
	"annual_return" numeric NOT NULL,
	"return_convention" text NOT NULL,
	"compounding_periods" numeric,
	"return_type" text NOT NULL,
	"annual_fee_rate" numeric NOT NULL,
	"wrapper" text NOT NULL,
	"taxable_growth_tax_rate" numeric NOT NULL,
	"future_inflation_rate" numeric NOT NULL,
	"stress_return_delta" numeric NOT NULL,
	"stress_inflation_delta" numeric NOT NULL,
	CONSTRAINT "growth_draft_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "retirement_draft_assumptions" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"annual_return" numeric NOT NULL,
	"annual_inflation" numeric NOT NULL,
	"annual_spending_change" numeric NOT NULL,
	"annual_fee_rate" numeric NOT NULL,
	"longevity_years" numeric NOT NULL,
	"early_return_shock" numeric NOT NULL,
	"early_return_shock_years" numeric NOT NULL,
	CONSTRAINT "retirement_draft_assumptions_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "retirement_draft_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"planned_retirement_date" date NOT NULL,
	"annual_spending" numeric NOT NULL,
	"annual_net_employment_income" numeric NOT NULL,
	"delayed_income_annual" numeric NOT NULL,
	"delayed_income_start_date" date NOT NULL,
	"pension_access_date" date NOT NULL,
	"taxable_withdrawal_tax_rate" numeric NOT NULL,
	"pension_withdrawal_tax_rate" numeric NOT NULL,
	"annual_employee_pension_contribution" numeric NOT NULL,
	"annual_employer_pension_contribution" numeric NOT NULL,
	"lower_income_rate" numeric NOT NULL,
	"housing_strategy" text NOT NULL,
	"housing_release_date" date NOT NULL,
	"housing_release_tax" numeric NOT NULL,
	"housing_release_fees" numeric NOT NULL,
	"housing_retained_value" numeric NOT NULL,
	CONSTRAINT "retirement_draft_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
ALTER TABLE "growth_draft_account" ADD CONSTRAINT "growth_draft_account_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."growth_draft_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "growth_draft_account" ADD CONSTRAINT "growth_draft_financial_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "growth_draft_flow" ADD CONSTRAINT "growth_draft_flow_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."growth_draft_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "growth_draft_plan" ADD CONSTRAINT "growth_draft_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_draft_assumptions" ADD CONSTRAINT "retirement_draft_assumptions_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."retirement_draft_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_draft_plan" ADD CONSTRAINT "retirement_draft_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;