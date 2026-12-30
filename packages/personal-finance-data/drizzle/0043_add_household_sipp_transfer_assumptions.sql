ALTER TABLE "household_scenario_member" ADD COLUMN "sipp_account_id" uuid;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD COLUMN "transfer_amount" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD COLUMN "interval_months" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD COLUMN "transfer_fee" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD COLUMN "cash_month" boolean;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD COLUMN "workplace_fee" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD COLUMN "sipp_fee" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "validation_trials" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD CONSTRAINT "scenario_sipp_fk" FOREIGN KEY ("household_id","sipp_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD CONSTRAINT "scenario_sipp_settings" CHECK (
    num_nonnulls("household_scenario_member"."sipp_account_id", "household_scenario_member"."transfer_amount", "household_scenario_member"."interval_months", "household_scenario_member"."transfer_fee", "household_scenario_member"."cash_month", "household_scenario_member"."workplace_fee", "household_scenario_member"."sipp_fee") in (0,7)
    and ("household_scenario_member"."sipp_account_id" is null or ("household_scenario_member"."pension_account_id" is not null and "household_scenario_member"."sipp_account_id" <> "household_scenario_member"."pension_account_id"))
    and "household_scenario_member"."interval_months" between 1 and 60 and "household_scenario_member"."transfer_fee" >= 0 and ("household_scenario_member"."transfer_amount" = 0 or "household_scenario_member"."transfer_amount" > "household_scenario_member"."transfer_fee")
    and "household_scenario_member"."workplace_fee" between 0 and 10 and "household_scenario_member"."sipp_fee" between 0 and 10);--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "scenario_validation_trials" CHECK ("household_scenario_plan"."validation_trials" between 1000 and 10000);