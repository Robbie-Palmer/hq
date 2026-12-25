ALTER TYPE "public"."plan_record_kind" ADD VALUE 'household_scenario' BEFORE 'property_history';--> statement-breakpoint
CREATE TABLE "household_scenario_member" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"stop_date" date NOT NULL,
	"monthly_take_home" numeric NOT NULL,
	"monthly_pension" numeric NOT NULL,
	"pension_account_id" uuid,
	"access_date" date,
	"monthly_later_income" numeric NOT NULL,
	"later_income_date" date,
	CONSTRAINT "household_scenario_member_household_id_plan_id_person_id_pk" PRIMARY KEY("household_id","plan_id","person_id"),
	CONSTRAINT "household_scenario_nonnegative_pay" CHECK ("household_scenario_member"."monthly_take_home" >= 0 AND "household_scenario_member"."monthly_pension" >= 0 AND "household_scenario_member"."monthly_later_income" >= 0)
);
--> statement-breakpoint
CREATE TABLE "household_scenario_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"currency" text NOT NULL,
	"annual_spending" numeric NOT NULL,
	"end_date" date NOT NULL,
	CONSTRAINT "household_scenario_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "household_scenario_budget" CHECK ("household_scenario_plan"."annual_spending" > 0)
);
--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD CONSTRAINT "household_scenario_member_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD CONSTRAINT "household_scenario_member_person_fk" FOREIGN KEY ("household_id","person_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_member" ADD CONSTRAINT "household_scenario_member_pension_fk" FOREIGN KEY ("household_id","pension_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "household_scenario_version_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;