CREATE TABLE "property_period" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"date" date NOT NULL,
	"use" text NOT NULL,
	"rent" numeric NOT NULL,
	"vacancy" numeric NOT NULL,
	"management" numeric NOT NULL,
	"repairs" numeric NOT NULL,
	"insurance" numeric NOT NULL,
	CONSTRAINT "property_period_household_id_plan_id_date_pk" PRIMARY KEY("household_id","plan_id","date"),
	CONSTRAINT "property_period_use" CHECK ("property_period"."use" in ('home','rental','second','vacant'))
);
--> statement-breakpoint
CREATE TABLE "property_profile" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"country" text NOT NULL,
	"region" text NOT NULL,
	"purchase_price" numeric NOT NULL,
	"allowable_costs" numeric NOT NULL,
	"receipt_id" uuid,
	"expense_id" uuid,
	CONSTRAINT "property_profile_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "property_price_check" CHECK ("property_profile"."purchase_price" > 0 and "property_profile"."allowable_costs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scenario_property_change" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"date" date NOT NULL,
	"use" text NOT NULL,
	"rent" numeric NOT NULL,
	"vacancy" numeric NOT NULL,
	"management" numeric NOT NULL,
	"repairs" numeric NOT NULL,
	"insurance" numeric NOT NULL,
	"ordinal" integer NOT NULL,
	"property_id" uuid NOT NULL,
	"sale_fees" numeric NOT NULL,
	CONSTRAINT "scenario_property_change_pk" PRIMARY KEY("household_id","plan_id","property_id","date"),
	CONSTRAINT "property_change_use" CHECK ("scenario_property_change"."use" in ('home','rental','second','vacant','sell'))
);
--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD COLUMN "retain" boolean;--> statement-breakpoint
ALTER TABLE "property_period" ADD CONSTRAINT "property_period_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."property_profile"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_profile" ADD CONSTRAINT "property_account_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."account_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_profile" ADD CONSTRAINT "property_receipt_fk" FOREIGN KEY ("household_id","receipt_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "property_profile" ADD CONSTRAINT "property_expense_fk" FOREIGN KEY ("household_id","expense_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "scenario_property_change" ADD CONSTRAINT "change_scenario_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenario_property_change" ADD CONSTRAINT "change_property_fk" FOREIGN KEY ("household_id","property_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- Household deletion cascades through both financial accounts and scenario
-- versions. Keep the references mandatory until the transaction commits.
ALTER TABLE "household_scenario_event"
  ALTER CONSTRAINT "scenario_event_property_id_fk" DEFERRABLE INITIALLY DEFERRED,
  ALTER CONSTRAINT "scenario_event_cash_id_fk" DEFERRABLE INITIALLY DEFERRED,
  ALTER CONSTRAINT "scenario_event_mortgage_id_fk" DEFERRABLE INITIALLY DEFERRED;
