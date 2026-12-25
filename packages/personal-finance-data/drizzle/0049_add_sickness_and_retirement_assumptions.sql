ALTER TABLE "household_scenario_event" ADD COLUMN "credit_from" date;--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD COLUMN "credit_through" date;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "premium_waiver" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "annual_pay" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "weekly_earnings" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "jurisdiction" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "other_income" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "esa" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "esa_until" date;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "pension_from" date;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "weekly_pension" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "credit_ssp" boolean;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "retirement_person_id" uuid;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "retirement_until" date;--> statement-breakpoint
ALTER TABLE "household_scenario_quote" ADD COLUMN "premium_waiver" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD CONSTRAINT "protection_retirement_member_fk" FOREIGN KEY ("household_id","plan_id","retirement_person_id") REFERENCES "public"."household_scenario_member"("household_id","plan_id","person_id") ON DELETE cascade ON UPDATE no action;