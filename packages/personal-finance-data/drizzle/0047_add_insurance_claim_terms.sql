ALTER TABLE "household_scenario_protection" ADD COLUMN "cover_end" date;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "exclusions" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "benefit_tax_percent" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "sick_pay" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "sick_months" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "initial_cost" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "monthly_cost" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "lump_delay" integer;