CREATE TABLE "household_position" (
	"household_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"revision" bigint NOT NULL,
	"author_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"creditor" uuid,
	"debtor" uuid,
	"outside_party" text,
	"property_key" text,
	CONSTRAINT "household_position_household_id_position_id_revision_pk" PRIMARY KEY("household_id","position_id","revision"),
	CONSTRAINT "position_parties" CHECK (num_nonnulls("household_position"."creditor","household_position"."debtor","household_position"."outside_party") = 2 and "household_position"."creditor" is distinct from "household_position"."debtor"),
	CONSTRAINT "position_kind" CHECK (("household_position"."kind" = 'loan' and "household_position"."property_key" is null) or ("household_position"."kind" = 'equity' and "household_position"."property_key" is not null and "household_position"."outside_party" is null))
);
--> statement-breakpoint
CREATE TABLE "household_position_entry" (
	"household_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"revision" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"date" date NOT NULL,
	"kind" text NOT NULL,
	"amount_pence" bigint NOT NULL,
	"account_key" text,
	"transfer_key" text,
	CONSTRAINT "household_position_entry_household_id_position_id_revision_ordinal_pk" PRIMARY KEY("household_id","position_id","revision","ordinal"),
	CONSTRAINT "entry_amount" CHECK (("household_position_entry"."kind" = 'balance' and "household_position_entry"."amount_pence" >= 0) or ("household_position_entry"."kind" in ('advance','repayment') and "household_position_entry"."amount_pence" > 0))
);
--> statement-breakpoint
ALTER TABLE "household_position" ADD CONSTRAINT "household_position_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position" ADD CONSTRAINT "household_position_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position" ADD CONSTRAINT "position_creditor_fk" FOREIGN KEY ("household_id","creditor") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position" ADD CONSTRAINT "position_debtor_fk" FOREIGN KEY ("household_id","debtor") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position" ADD CONSTRAINT "position_home_fk" FOREIGN KEY ("household_id","property_key") REFERENCES "public"."financial_account"("household_id","external_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position_entry" ADD CONSTRAINT "entry_position_fk" FOREIGN KEY ("household_id","position_id","revision") REFERENCES "public"."household_position"("household_id","position_id","revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position_entry" ADD CONSTRAINT "entry_account_fk" FOREIGN KEY ("household_id","account_key") REFERENCES "public"."financial_account"("household_id","external_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_position_entry" ADD CONSTRAINT "entry_transfer_fk" FOREIGN KEY ("household_id","transfer_key") REFERENCES "public"."transfer_fact"("household_id","external_key") ON DELETE cascade ON UPDATE no action;