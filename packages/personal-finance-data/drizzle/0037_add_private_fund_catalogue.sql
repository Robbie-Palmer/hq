CREATE TABLE "personal_catalogue" (
	"user_id" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "personal_fund" (
	"user_id" text NOT NULL,
	"isin" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"policy" text NOT NULL,
	"hedging" text NOT NULL,
	"cost_bps" integer,
	"cost_date" date,
	"report_date" date,
	CONSTRAINT "personal_fund_user_id_isin_pk" PRIMARY KEY("user_id","isin")
);
--> statement-breakpoint
CREATE TABLE "personal_fund_allocation" (
	"user_id" text NOT NULL,
	"household_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"isin" text NOT NULL,
	"basis_points" integer NOT NULL,
	CONSTRAINT "personal_fund_allocation_user_id_household_id_source_id_isin_pk" PRIMARY KEY("user_id","household_id","source_id","isin"),
	CONSTRAINT "fund_allocation_range" CHECK ("personal_fund_allocation"."basis_points" between 1 and 10000)
);
--> statement-breakpoint
ALTER TABLE "personal_catalogue" ADD CONSTRAINT "personal_catalogue_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_fund" ADD CONSTRAINT "personal_fund_user_id_personal_catalogue_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."personal_catalogue"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_fund_allocation" ADD CONSTRAINT "personal_fund_allocation_user_id_isin_personal_fund_user_id_isin_fk" FOREIGN KEY ("user_id","isin") REFERENCES "public"."personal_fund"("user_id","isin") ON DELETE cascade ON UPDATE no action;