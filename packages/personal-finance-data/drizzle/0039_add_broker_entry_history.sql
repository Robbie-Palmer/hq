CREATE TABLE "broker_entry" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"ref" text NOT NULL,
	"date" date NOT NULL,
	"kind" text NOT NULL,
	"units" numeric(24, 12) NOT NULL,
	"amount" bigint NOT NULL,
	"fees" bigint NOT NULL,
	CONSTRAINT "broker_entry_household_id_plan_id_ref_pk" PRIMARY KEY("household_id","plan_id","ref"),
	CONSTRAINT "broker_entry_nonnegative" CHECK (least("broker_entry"."units","broker_entry"."amount","broker_entry"."fees") >= 0)
);
--> statement-breakpoint
ALTER TABLE "broker_entry" ADD CONSTRAINT "broker_entry_fund_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."fund_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;