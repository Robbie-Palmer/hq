CREATE TABLE "mortgage_scenario_rate_change" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"date" date NOT NULL,
	"rate" numeric NOT NULL,
	CONSTRAINT "mortgage_scenario_rate_change_pk" PRIMARY KEY("household_id","plan_id","ordinal"),
	CONSTRAINT "mortgage_scenario_rate_change_value_check" CHECK ("mortgage_scenario_rate_change"."ordinal" >= 0 and "mortgage_scenario_rate_change"."rate" between 0 and 1)
);
--> statement-breakpoint
ALTER TABLE "mortgage_scenario_rate_change" ADD CONSTRAINT "mortgage_scenario_rate_change_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."mortgage_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;