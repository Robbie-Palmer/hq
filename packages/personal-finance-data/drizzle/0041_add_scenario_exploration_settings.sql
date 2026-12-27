CREATE TABLE "retirement_exploration_access" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"date" date NOT NULL,
	"ordinal" integer NOT NULL,
	CONSTRAINT "retirement_access_pk" PRIMARY KEY("household_id","plan_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "retirement_exploration" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"risk_stocks" integer,
	"risk_cash" integer,
	"risk_cash_rate" numeric,
	"job_id" text,
	"age" integer,
	"end_age" integer,
	"until" date,
	"initial_fall" numeric,
	"retirement_fall" numeric,
	"include_pension" boolean,
	"mode" text,
	"control" boolean,
	"trials" integer,
	"seed" bigint,
	"cut" integer,
	"grid_annual" integer,
	"grid_interval" integer,
	"grid_trials" integer,
	"grid_seed" bigint,
	"lean" integer,
	"fat" integer,
	"barista" integer,
	CONSTRAINT "retirement_exploration_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "retirement_risk_mix" CHECK ((num_nonnulls("retirement_exploration"."risk_stocks","retirement_exploration"."risk_cash","retirement_exploration"."risk_cash_rate") = 0 or
    (num_nonnulls("retirement_exploration"."risk_stocks","retirement_exploration"."risk_cash","retirement_exploration"."risk_cash_rate") = 3 and "retirement_exploration"."risk_stocks" >= 0 and "retirement_exploration"."risk_cash" >= 0 and "retirement_exploration"."risk_stocks" + "retirement_exploration"."risk_cash" <= 100 and "retirement_exploration"."risk_cash_rate" between -10 and 100)))
);
--> statement-breakpoint
CREATE TABLE "household_scenario_allocation" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"amount" numeric NOT NULL,
	"ordinal" integer NOT NULL,
	CONSTRAINT "scenario_allocation_pk" PRIMARY KEY("household_id","plan_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "household_scenario_protection" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"type" text NOT NULL,
	"incident" date NOT NULL,
	"absent" integer NOT NULL,
	"wait" integer NOT NULL,
	"limit" integer NOT NULL,
	"monthly" numeric NOT NULL,
	"premium" numeric NOT NULL,
	"lump" numeric NOT NULL,
	CONSTRAINT "household_scenario_protection_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "risk_stocks" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "risk_cash" integer;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "risk_cash_rate" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "compare_id" text;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "allocation_cost" numeric;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "allocation_source" uuid;--> statement-breakpoint
ALTER TABLE "retirement_exploration_access" ADD CONSTRAINT "access_exploration_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."retirement_exploration"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_exploration_access" ADD CONSTRAINT "access_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "retirement_exploration" ADD CONSTRAINT "exploration_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."retirement_draft_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_allocation" ADD CONSTRAINT "allocation_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_allocation" ADD CONSTRAINT "allocation_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "household_scenario_protection" ADD CONSTRAINT "protection_member_fk" FOREIGN KEY ("household_id","plan_id","person_id") REFERENCES "public"."household_scenario_member"("household_id","plan_id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "allocation_source_fk" FOREIGN KEY ("household_id","allocation_source") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "scenario_risk_mix" CHECK ((num_nonnulls("household_scenario_plan"."risk_stocks","household_scenario_plan"."risk_cash","household_scenario_plan"."risk_cash_rate") = 0 or
    (num_nonnulls("household_scenario_plan"."risk_stocks","household_scenario_plan"."risk_cash","household_scenario_plan"."risk_cash_rate") = 3 and "household_scenario_plan"."risk_stocks" >= 0 and "household_scenario_plan"."risk_cash" >= 0 and "household_scenario_plan"."risk_stocks" + "household_scenario_plan"."risk_cash" <= 100 and "household_scenario_plan"."risk_cash_rate" between -10 and 100)));