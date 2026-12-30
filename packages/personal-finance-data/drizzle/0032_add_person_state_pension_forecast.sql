CREATE TABLE "person_state_pension" (
	"household_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"as_of_date" date NOT NULL,
	"source" text NOT NULL,
	"annual_net" numeric(9, 2) NOT NULL,
	"qualifying_years" integer,
	"accrued_net" numeric(9, 2),
	CONSTRAINT "person_state_pension_household_id_person_id_pk" PRIMARY KEY("household_id","person_id"),
	CONSTRAINT "state_pension_amounts" CHECK ("person_state_pension"."annual_net" > 0 and ("person_state_pension"."accrued_net" is null or ("person_state_pension"."accrued_net" >= 0 and "person_state_pension"."qualifying_years" is not null))),
	CONSTRAINT "state_pension_years" CHECK ("person_state_pension"."qualifying_years" between 0 and 60),
	CONSTRAINT "state_pension_source" CHECK (length(btrim("person_state_pension"."source")) between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "person_state_pension" ADD CONSTRAINT "state_pension_person_fk" FOREIGN KEY ("household_id","person_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;