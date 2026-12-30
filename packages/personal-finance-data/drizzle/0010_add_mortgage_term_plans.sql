CREATE TYPE "public"."mortgage_schedule_kind" AS ENUM('fee', 'overpayment', 'term_change');--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'mortgage_terms';--> statement-breakpoint
CREATE TABLE "mortgage_schedule_entry" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" "mortgage_schedule_kind" NOT NULL,
	"ordinal" integer NOT NULL,
	"effective_on" date NOT NULL,
	"amount" numeric(24, 8),
	"remaining_term_months" integer,
	CONSTRAINT "mortgage_schedule_entry_household_id_plan_id_kind_ordinal_pk" PRIMARY KEY("household_id","plan_id","kind","ordinal"),
	CONSTRAINT "mortgage_schedule_ordinal_check" CHECK ("mortgage_schedule_entry"."ordinal" >= 0),
	CONSTRAINT "mortgage_schedule_entry_value_check" CHECK ((
    "mortgage_schedule_entry"."kind" in ('fee', 'overpayment') and "mortgage_schedule_entry"."amount" is not null
    and "mortgage_schedule_entry"."amount" >= 0 and "mortgage_schedule_entry"."remaining_term_months" is null
  ) or (
    "mortgage_schedule_entry"."kind" = 'term_change' and "mortgage_schedule_entry"."amount" is null
    and "mortgage_schedule_entry"."remaining_term_months" is not null and "mortgage_schedule_entry"."remaining_term_months" > 0
  ))
);
--> statement-breakpoint
CREATE TABLE "mortgage_terms_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"first_payment_date" date NOT NULL,
	"remaining_term_months" integer NOT NULL,
	"allowance_amount" numeric(24, 8),
	"allowance_charge_rate" numeric(20, 12),
	CONSTRAINT "mortgage_terms_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "mortgage_terms_months_check" CHECK ("mortgage_terms_plan"."remaining_term_months" > 0),
	CONSTRAINT "mortgage_terms_allowance_check" CHECK ((
    "mortgage_terms_plan"."allowance_amount" is null and "mortgage_terms_plan"."allowance_charge_rate" is null
  ) or (
    "mortgage_terms_plan"."allowance_amount" is not null and "mortgage_terms_plan"."allowance_amount" >= 0
    and "mortgage_terms_plan"."allowance_charge_rate" is not null and "mortgage_terms_plan"."allowance_charge_rate" between 0 and 1
  ))
);
--> statement-breakpoint
ALTER TABLE "account_plan" DROP CONSTRAINT "account_plan_household_id_linked_account_id_financial_account_household_id_id_fk";
--> statement-breakpoint
ALTER TABLE "mortgage_schedule_entry" ADD CONSTRAINT "mortgage_schedule_entry_household_id_plan_id_mortgage_terms_plan_household_id_plan_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."mortgage_terms_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mortgage_terms_plan" ADD CONSTRAINT "mortgage_terms_plan_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mortgage_terms_plan" ADD CONSTRAINT "mortgage_terms_plan_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_plan" ADD CONSTRAINT "account_plan_household_id_linked_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","linked_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_plan" ALTER CONSTRAINT "account_plan_household_id_linked_account_id_financial_account_household_id_id_fk" DEFERRABLE INITIALLY DEFERRED;
