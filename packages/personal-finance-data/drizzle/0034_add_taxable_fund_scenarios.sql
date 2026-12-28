ALTER TYPE "public"."plan_record_kind" ADD VALUE 'fund_scenario' BEFORE 'property_history';--> statement-breakpoint
CREATE TABLE "fund_scenario_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"account_id" uuid,
	"name" text NOT NULL,
	"date" date NOT NULL,
	"isin" text,
	"jurisdiction" text NOT NULL,
	"fund" text NOT NULL,
	"rules" text NOT NULL,
	"amount" numeric NOT NULL,
	"pooled_cost" numeric NOT NULL,
	"isa" numeric NOT NULL,
	"pay" numeric NOT NULL,
	"total_return" numeric NOT NULL,
	"income_yield" numeric NOT NULL,
	"dividends" numeric NOT NULL,
	"interest" numeric NOT NULL,
	"gains" numeric NOT NULL,
	"working_years" integer NOT NULL,
	"retirement_years" integer NOT NULL,
	"retirement_income" numeric NOT NULL,
	"draw" numeric NOT NULL,
	"first_room" numeric NOT NULL,
	"later_room" numeric NOT NULL,
	"exempt_only" boolean NOT NULL,
	CONSTRAINT "fund_scenario_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "fund_scenario_amounts" CHECK (least("fund_scenario_plan"."amount","fund_scenario_plan"."pooled_cost","fund_scenario_plan"."isa","fund_scenario_plan"."pay","fund_scenario_plan"."dividends","fund_scenario_plan"."interest","fund_scenario_plan"."gains","fund_scenario_plan"."retirement_income","fund_scenario_plan"."draw","fund_scenario_plan"."first_room","fund_scenario_plan"."later_room") >= 0),
	CONSTRAINT "fund_scenario_horizon" CHECK ("fund_scenario_plan"."working_years" >= 0 and "fund_scenario_plan"."retirement_years" >= 0 and "fund_scenario_plan"."working_years" + "fund_scenario_plan"."retirement_years" between 1 and 100),
	CONSTRAINT "fund_scenario_rates" CHECK ("fund_scenario_plan"."total_return" > -1 and "fund_scenario_plan"."total_return" <= 1 and "fund_scenario_plan"."income_yield" between 0 and 1)
);
--> statement-breakpoint
ALTER TABLE "fund_scenario_plan" ADD CONSTRAINT "fund_scenario_version_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_scenario_plan" ADD CONSTRAINT "fund_scenario_member_fk" FOREIGN KEY ("household_id","person_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_scenario_plan" ADD CONSTRAINT "fund_scenario_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;