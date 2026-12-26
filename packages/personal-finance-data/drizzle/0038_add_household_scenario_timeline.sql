CREATE TABLE "household_scenario_event" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"date" date NOT NULL,
	"through" date,
	"person_id" uuid,
	"job_id" text,
	"amount" numeric,
	"monthly_take_home" numeric,
	"monthly_pension" numeric,
	"day_rate" numeric,
	"days_per_week" numeric,
	"weeks_off" numeric,
	"annual_costs" numeric,
	"director_salary" numeric,
	"jurisdiction" text,
	"property_id" uuid,
	"cash_id" uuid,
	"mortgage_id" uuid,
	"sale_price" numeric,
	"replacement_price" numeric,
	"fees" numeric,
	"tax" numeric,
	CONSTRAINT "household_scenario_event_household_id_plan_id_event_key_pk" PRIMARY KEY("household_id","plan_id","event_key")
);
--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD COLUMN "scope_person_id" uuid;--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD CONSTRAINT "scenario_event_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD CONSTRAINT "scenario_event_person_fk" FOREIGN KEY ("household_id","plan_id","person_id") REFERENCES "public"."household_scenario_member"("household_id","plan_id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD CONSTRAINT "scenario_event_property_id_fk" FOREIGN KEY ("household_id","property_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD CONSTRAINT "scenario_event_cash_id_fk" FOREIGN KEY ("household_id","cash_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_event" ADD CONSTRAINT "scenario_event_mortgage_id_fk" FOREIGN KEY ("household_id","mortgage_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_plan" ADD CONSTRAINT "scenario_scope_fk" FOREIGN KEY ("household_id","scope_person_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE no action ON UPDATE no action;