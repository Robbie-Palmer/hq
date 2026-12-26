CREATE TABLE "household_scenario_landlord" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"share" numeric NOT NULL,
	"income" numeric NOT NULL,
	"later_income" numeric NOT NULL,
	CONSTRAINT "household_scenario_landlord_household_id_plan_id_person_id_pk" PRIMARY KEY("household_id","plan_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "household_scenario_rental" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"existing" boolean NOT NULL,
	"start" date NOT NULL,
	"value" numeric NOT NULL,
	"region" text NOT NULL,
	"additional" boolean NOT NULL,
	"cost_basis" numeric NOT NULL,
	"purchase_fees" numeric NOT NULL,
	"sale_fees" numeric NOT NULL,
	"rent" numeric NOT NULL,
	"vacancy" numeric NOT NULL,
	"management" numeric NOT NULL,
	"repairs" numeric NOT NULL,
	"insurance" numeric NOT NULL,
	"growth" numeric NOT NULL,
	"loan" numeric NOT NULL,
	"interest_only" boolean NOT NULL,
	"rate" numeric NOT NULL,
	"years" integer NOT NULL,
	"reset_date" date,
	"reset_rate" numeric NOT NULL,
	"reset_fee" numeric NOT NULL,
	"sale_date" date,
	"benchmark_rate" numeric NOT NULL,
	CONSTRAINT "household_scenario_rental_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
ALTER TABLE "household_scenario_landlord" ADD CONSTRAINT "landlord_rental_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_rental"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_landlord" ADD CONSTRAINT "landlord_person_fk" FOREIGN KEY ("household_id","plan_id","person_id") REFERENCES "public"."household_scenario_member"("household_id","plan_id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_scenario_rental" ADD CONSTRAINT "rental_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."household_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;