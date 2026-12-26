CREATE TABLE "personal_position" (
	"user_id" text NOT NULL,
	"household_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"isin" text NOT NULL,
	"date" date NOT NULL,
	"units" numeric(24, 10) NOT NULL,
	"cash_minor" bigint NOT NULL,
	"closing_minor" bigint,
	CONSTRAINT "personal_position_user_id_household_id_source_id_date_pk" PRIMARY KEY("user_id","household_id","source_id","date"),
	CONSTRAINT "personal_position_units" CHECK ("personal_position"."units" >= 0)
);
--> statement-breakpoint
ALTER TABLE "personal_position" ADD CONSTRAINT "personal_position_user_id_personal_catalogue_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."personal_catalogue"("user_id") ON DELETE cascade ON UPDATE no action;