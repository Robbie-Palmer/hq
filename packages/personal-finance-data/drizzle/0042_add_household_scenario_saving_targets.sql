ALTER TABLE "household_scenario_plan" ADD COLUMN "monthly_budget" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "essential_monthly" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "reserve_months" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "minimum_success" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "scenario_optimiser_settings" CHECK (
    num_nonnulls("household_scenario_plan"."monthly_budget", "household_scenario_plan"."essential_monthly", "household_scenario_plan"."reserve_months", "household_scenario_plan"."minimum_success") in (0, 4)
    and "household_scenario_plan"."monthly_budget" between 0 and 1000000000 and "household_scenario_plan"."essential_monthly" between 0 and 1000000000
    and "household_scenario_plan"."reserve_months" between 0 and 36 and "household_scenario_plan"."minimum_success" between 1 and 100);