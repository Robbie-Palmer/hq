ALTER TABLE "retirement_draft_plan" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "retirement_draft_plan" ADD COLUMN "pension_access_override" date;--> statement-breakpoint
ALTER TABLE "retirement_draft_plan" ADD COLUMN "housing_property_id" uuid;--> statement-breakpoint
ALTER TABLE "retirement_draft_plan" ADD CONSTRAINT "retirement_draft_property_fk" FOREIGN KEY ("household_id","housing_property_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "retirement_draft_plan" ADD CONSTRAINT "retirement_draft_currency_check" CHECK ("retirement_draft_plan"."currency" in ('GBP', 'USD', 'EUR'));--> statement-breakpoint
ALTER TABLE "retirement_draft_plan" ADD CONSTRAINT "retirement_draft_property_currency_check" CHECK ("retirement_draft_plan"."housing_property_id" is null or "retirement_draft_plan"."currency" is not null);