CREATE TYPE "public"."recurring_compensation_kind" AS ENUM('takeHomeIncome', 'sideIncome', 'employeePension', 'employerPension');--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" DROP CONSTRAINT "recurring_flow_plan_amount_check";--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD COLUMN "gross_amount" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD COLUMN "compensation_kind" "recurring_compensation_kind";--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD COLUMN "received_amount" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD COLUMN "received_currency" char(3);--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD COLUMN "conversion_fee_amount" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD COLUMN "conversion_provider" text;--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_distinct_endpoint_check" CHECK ("recurring_flow_plan"."from_account_id" is null or "recurring_flow_plan"."to_account_id" is null or "recurring_flow_plan"."from_account_id" <> "recurring_flow_plan"."to_account_id");--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_name_check" CHECK (btrim("recurring_flow_plan"."name") <> '');--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_currency_check" CHECK ("recurring_flow_plan"."currency" in ('GBP', 'USD', 'EUR'));--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_formula_frequency_check" CHECK ("recurring_flow_plan"."formula_percent" is null or "recurring_flow_plan"."frequency" = 'monthly');--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_compensation_check" CHECK ("recurring_flow_plan"."compensation_kind" is null or ("recurring_flow_plan"."from_account_id" is null and "recurring_flow_plan"."to_account_id" is not null and "recurring_flow_plan"."amount" is not null));--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_gross_amount_check" CHECK ("recurring_flow_plan"."gross_amount" is null or ("recurring_flow_plan"."compensation_kind" is not null and "recurring_flow_plan"."compensation_kind" = 'takeHomeIncome' and "recurring_flow_plan"."amount" is not null and "recurring_flow_plan"."gross_amount" >= "recurring_flow_plan"."amount"));--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_conversion_check" CHECK ((
    "recurring_flow_plan"."received_amount" is null and "recurring_flow_plan"."received_currency" is null and "recurring_flow_plan"."conversion_fee_amount" is null and "recurring_flow_plan"."conversion_provider" is null
  ) or (
    "recurring_flow_plan"."amount" is not null and "recurring_flow_plan"."formula_percent" is null and "recurring_flow_plan"."to_account_id" is not null
    and "recurring_flow_plan"."received_amount" is not null and "recurring_flow_plan"."received_amount" > 0
    and "recurring_flow_plan"."received_currency" is not null and "recurring_flow_plan"."received_currency" in ('GBP', 'USD', 'EUR') and "recurring_flow_plan"."received_currency" <> "recurring_flow_plan"."currency"
    and ("recurring_flow_plan"."conversion_fee_amount" is null or "recurring_flow_plan"."conversion_fee_amount" >= 0)
    and "recurring_flow_plan"."conversion_provider" is not null and btrim("recurring_flow_plan"."conversion_provider") <> ''
  ));--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_amount_check" CHECK ((
    "recurring_flow_plan"."amount" is not null and "recurring_flow_plan"."amount" > 0 and "recurring_flow_plan"."formula_percent" is null and "recurring_flow_plan"."formula_floor" is null
  ) or (
    "recurring_flow_plan"."amount" is null and "recurring_flow_plan"."formula_percent" is not null and "recurring_flow_plan"."formula_percent" > 0 and "recurring_flow_plan"."formula_percent" < 1
    and "recurring_flow_plan"."formula_floor" is not null and "recurring_flow_plan"."formula_floor" >= 0
  ));