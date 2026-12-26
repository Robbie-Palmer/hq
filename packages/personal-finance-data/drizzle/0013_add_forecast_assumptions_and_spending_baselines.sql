CREATE TYPE "public"."forecast_assumption_kind" AS ENUM('income', 'expenditure');--> statement-breakpoint
CREATE TYPE "public"."forecast_assumption_set_status" AS ENUM('active', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."forecast_assumption_source" AS ENUM('manual', 'manual-take-home', 'tax-derived');--> statement-breakpoint
CREATE TYPE "public"."spending_baseline_source" AS ENUM('manual', 'reconciled');--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'forecast_assumption_set';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'spending_baseline';--> statement-breakpoint
CREATE TABLE "forecast_assumption" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text NOT NULL,
	"kind" "forecast_assumption_kind" NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"minimum_change" numeric NOT NULL,
	"expected_change" numeric NOT NULL,
	"maximum_change" numeric NOT NULL,
	"currency" text NOT NULL,
	"confidence" numeric,
	"account_id" uuid,
	"source_kind" "forecast_assumption_source" NOT NULL,
	"tax_year" text,
	"calculation_version" text,
	"rule_dataset_version" text,
	"source_notes" text,
	CONSTRAINT "forecast_assumption_pk" PRIMARY KEY("household_id","plan_id","id"),
	CONSTRAINT "forecast_assumption_dates_check" CHECK ("forecast_assumption"."end_date" is null or "forecast_assumption"."end_date" >= "forecast_assumption"."start_date"),
	CONSTRAINT "forecast_assumption_range_check" CHECK ("forecast_assumption"."minimum_change" <= "forecast_assumption"."expected_change" and "forecast_assumption"."expected_change" <= "forecast_assumption"."maximum_change"),
	CONSTRAINT "forecast_assumption_currency_check" CHECK ("forecast_assumption"."currency" in ('GBP', 'USD', 'EUR')),
	CONSTRAINT "forecast_assumption_confidence_check" CHECK ("forecast_assumption"."confidence" between 0 and 1),
	CONSTRAINT "forecast_assumption_income_account_check" CHECK ("forecast_assumption"."kind" <> 'income' or "forecast_assumption"."account_id" is not null),
	CONSTRAINT "forecast_assumption_take_home_check" CHECK ("forecast_assumption"."source_kind" <> 'manual-take-home' or "forecast_assumption"."kind" = 'income'),
	CONSTRAINT "forecast_assumption_source_check" CHECK (
    num_nonnulls("forecast_assumption"."tax_year", "forecast_assumption"."calculation_version", "forecast_assumption"."rule_dataset_version")
      = case when "forecast_assumption"."source_kind" = 'tax-derived' then 3 else 0 end
  )
);
--> statement-breakpoint
CREATE TABLE "forecast_assumption_owner" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"assumption_id" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"share" numeric NOT NULL,
	CONSTRAINT "forecast_assumption_owner_pk" PRIMARY KEY("household_id","plan_id","assumption_id","entity_id"),
	CONSTRAINT "forecast_assumption_owner_share_check" CHECK ("forecast_assumption_owner"."share" > 0 and "forecast_assumption_owner"."share" <= 1)
);
--> statement-breakpoint
CREATE TABLE "forecast_assumption_set_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"series_id" text NOT NULL,
	"name" text NOT NULL,
	"set_version" integer NOT NULL,
	"status" "forecast_assumption_set_status" NOT NULL,
	"supersedes_set_id" text,
	CONSTRAINT "forecast_assumption_set_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "forecast_assumption_set_version_check" CHECK ("forecast_assumption_set_plan"."set_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "spending_baseline_owner" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"share" numeric NOT NULL,
	CONSTRAINT "spending_baseline_owner_pk" PRIMARY KEY("household_id","plan_id","entity_id"),
	CONSTRAINT "spending_baseline_owner_share_check" CHECK ("spending_baseline_owner"."share" > 0 and "spending_baseline_owner"."share" <= 1)
);
--> statement-breakpoint
CREATE TABLE "spending_baseline_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"series_id" text NOT NULL,
	"effective_date" date NOT NULL,
	"annual_essential_spending" numeric NOT NULL,
	"annual_discretionary_spending" numeric NOT NULL,
	"annual_debt_cash_flow" numeric NOT NULL,
	"currency" text NOT NULL,
	"source_kind" "spending_baseline_source" NOT NULL,
	"period_start_date" date,
	"period_end_date" date,
	"source_notes" text,
	CONSTRAINT "spending_baseline_plan_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "spending_baseline_currency_check" CHECK ("spending_baseline_plan"."currency" in ('GBP', 'USD', 'EUR')),
	CONSTRAINT "spending_baseline_amounts_check" CHECK (
    "spending_baseline_plan"."annual_essential_spending" >= 0 and "spending_baseline_plan"."annual_discretionary_spending" >= 0 and "spending_baseline_plan"."annual_debt_cash_flow" >= 0
  ),
	CONSTRAINT "spending_baseline_source_check" CHECK (
    num_nonnulls("spending_baseline_plan"."period_start_date", "spending_baseline_plan"."period_end_date")
      = case when "spending_baseline_plan"."source_kind" = 'reconciled' then 2 else 0 end
    and ("spending_baseline_plan"."period_start_date" <= "spending_baseline_plan"."period_end_date" or "spending_baseline_plan"."period_start_date" is null)
  )
);
--> statement-breakpoint
ALTER TABLE "forecast_assumption" ADD CONSTRAINT "forecast_assumption_set_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."forecast_assumption_set_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_assumption" ADD CONSTRAINT "forecast_assumption_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_assumption_owner" ADD CONSTRAINT "forecast_assumption_owner_input_fk" FOREIGN KEY ("household_id","plan_id","assumption_id") REFERENCES "public"."forecast_assumption"("household_id","plan_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_assumption_owner" ADD CONSTRAINT "forecast_assumption_owner_entity_fk" FOREIGN KEY ("household_id","entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_assumption_set_plan" ADD CONSTRAINT "forecast_assumption_set_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spending_baseline_owner" ADD CONSTRAINT "spending_baseline_owner_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."spending_baseline_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spending_baseline_owner" ADD CONSTRAINT "spending_baseline_owner_entity_fk" FOREIGN KEY ("household_id","entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spending_baseline_plan" ADD CONSTRAINT "spending_baseline_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_assumption_order_uidx" ON "forecast_assumption" USING btree ("household_id","plan_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_assumption_owner_order_uidx" ON "forecast_assumption_owner" USING btree ("household_id","plan_id","assumption_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "spending_baseline_owner_order_uidx" ON "spending_baseline_owner" USING btree ("household_id","plan_id","ordinal");