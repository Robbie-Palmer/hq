ALTER TYPE "public"."plan_record_kind" ADD VALUE 'saving_scenario' BEFORE 'property_history';--> statement-breakpoint
CREATE TABLE "saving_scenario_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"name" text NOT NULL,
	"start_date" date NOT NULL,
	"retirement_date" date NOT NULL,
	"annual_extra" numeric NOT NULL,
	"allowance_date" date NOT NULL,
	"isa_used" numeric NOT NULL,
	"pension_paid" numeric,
	"shock_percent" numeric NOT NULL,
	CONSTRAINT "saving_scenario_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "saving_scenario_inputs" CHECK ("saving_scenario_plan"."annual_extra" > 0 AND "saving_scenario_plan"."isa_used" >= 0 AND "saving_scenario_plan"."pension_paid" >= 0 AND "saving_scenario_plan"."shock_percent" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE TABLE "saving_scenario_tier" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"employee_rate_up_to_basis_points" integer NOT NULL,
	"match_ratio_basis_points" integer NOT NULL,
	CONSTRAINT "saving_scenario_tier_pk" PRIMARY KEY("household_id","plan_id","employee_rate_up_to_basis_points"),
	CONSTRAINT "saving_tier_rates" CHECK ("saving_scenario_tier"."employee_rate_up_to_basis_points" BETWEEN 1 AND 10000 AND "saving_scenario_tier"."match_ratio_basis_points" BETWEEN 0 AND 100000)
);
--> statement-breakpoint
ALTER TABLE "saving_scenario_plan" ADD CONSTRAINT "saving_scenario_version_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saving_scenario_plan" ADD CONSTRAINT "saving_scenario_person_fk" FOREIGN KEY ("household_id","person_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saving_scenario_tier" ADD CONSTRAINT "saving_tier_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."saving_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;