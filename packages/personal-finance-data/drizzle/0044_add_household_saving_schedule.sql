CREATE TABLE "household_scenario_saving" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"amount" numeric NOT NULL,
	"ordinal" integer NOT NULL,
	"start" date NOT NULL,
	"until" date,
	CONSTRAINT "scenario_saving_pk" PRIMARY KEY("household_id","plan_id","ordinal"),
	CONSTRAINT "saving_dates_amount" CHECK ("household_scenario_saving"."amount" > 0 and ("household_scenario_saving"."until" is null or "household_scenario_saving"."until" > "household_scenario_saving"."start"))
);
--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "saving_reserve" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "saving_transfers" boolean;--> statement-breakpoint
ALTER TABLE "household_scenario_saving" ADD CONSTRAINT "saving_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_saving" ADD CONSTRAINT "saving_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "scenario_saving_settings" CHECK (num_nonnulls("household_scenario_plan"."saving_reserve","household_scenario_plan"."saving_transfers") in (0,2) and "household_scenario_plan"."saving_reserve" >= 0);