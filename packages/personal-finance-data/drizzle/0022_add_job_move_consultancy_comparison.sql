CREATE TABLE "job_move_consultancy_comparison" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"salaried_role" text NOT NULL,
	"salaried_weeks_off" numeric NOT NULL,
	"contractor_weeks_off" numeric,
	"working_days_per_week" numeric NOT NULL,
	"day_rate" numeric NOT NULL,
	"annual_costs" numeric NOT NULL,
	"director_salary" numeric NOT NULL,
	"company_pension" numeric,
	CONSTRAINT "job_move_consultancy_comparison_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
ALTER TABLE "job_move_consultancy_comparison" ADD CONSTRAINT "job_move_consultancy_comparison_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."job_move_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;