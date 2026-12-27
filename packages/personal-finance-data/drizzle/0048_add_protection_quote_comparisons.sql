CREATE TABLE "household_scenario_quote" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"wait" integer NOT NULL,
	"limit" integer NOT NULL,
	"monthly" numeric NOT NULL,
	"premium" numeric NOT NULL,
	"lump" numeric NOT NULL,
	"cover_end" date,
	"exclusions" text,
	"benefit_tax_percent" numeric,
	"lump_delay" integer,
	"provider" text,
	"product" text,
	"occupation" text,
	"premium_basis" text,
	"indexation" text,
	"review_notes" text,
	"declined_percent" numeric,
	CONSTRAINT "household_scenario_quote_household_id_plan_id_ordinal_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "product" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "occupation" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "premium_basis" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "indexation" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "review_notes" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "declined_percent" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "existing_lump" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "support" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "both" boolean;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "combine" boolean;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "mortality" text;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "incidence" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "recovery" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "max_risk" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD COLUMN "discount" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_quote" ADD CONSTRAINT "quote_protection_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_protection"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;