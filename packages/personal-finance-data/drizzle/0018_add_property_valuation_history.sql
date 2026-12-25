ALTER TYPE "public"."plan_record_kind" ADD VALUE 'property_history';--> statement-breakpoint
CREATE TABLE "property_history_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"dataset_version" text NOT NULL,
	"anchor_valuation_id" text NOT NULL,
	"selected_valuation_id" text,
	"assessed_at" date NOT NULL,
	"stale_after_days" integer NOT NULL,
	"range_percent" numeric NOT NULL,
	"range_rule" text NOT NULL,
	CONSTRAINT "property_history_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "property_history_series" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"geography_code" text NOT NULL,
	"property_type" text NOT NULL,
	"geography_match" text NOT NULL,
	"property_type_match" text NOT NULL,
	CONSTRAINT "property_history_series_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "property_history_target" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"date" date NOT NULL,
	CONSTRAINT "property_history_target_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "property_history_valuation" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"id" text NOT NULL,
	"date" date NOT NULL,
	"value" numeric NOT NULL,
	"kind" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_name" text NOT NULL,
	"source_date" date NOT NULL,
	"source_date_kind" text NOT NULL,
	"geography_name" text NOT NULL,
	"geography_code" text,
	"geography_precision" text NOT NULL,
	"data_status" text NOT NULL,
	"revision_note" text,
	"uncertainty_explanation" text,
	"lower" numeric,
	"upper" numeric,
	"range_rule" text,
	"explanation" text NOT NULL,
	"assessed_at" date NOT NULL,
	"stale_after_days" integer NOT NULL,
	CONSTRAINT "property_history_valuation_pk" PRIMARY KEY("household_id","plan_id","ordinal"),
	CONSTRAINT "property_history_uncertainty_check" CHECK (("property_history_valuation"."uncertainty_explanation" is not null and num_nonnulls("property_history_valuation"."lower", "property_history_valuation"."upper", "property_history_valuation"."range_rule") = 0) or ("property_history_valuation"."uncertainty_explanation" is null and num_nonnulls("property_history_valuation"."lower", "property_history_valuation"."upper", "property_history_valuation"."range_rule") = 3))
);
--> statement-breakpoint
ALTER TABLE "property_history_plan" ADD CONSTRAINT "property_history_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_history_plan" ADD CONSTRAINT "property_history_plan_account_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_history_series" ADD CONSTRAINT "property_history_series_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."property_history_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_history_target" ADD CONSTRAINT "property_history_target_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."property_history_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_history_valuation" ADD CONSTRAINT "property_history_valuation_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."property_history_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;