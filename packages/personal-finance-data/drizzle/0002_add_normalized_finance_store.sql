CREATE TYPE "public"."finance_asset_type" AS ENUM('cash', 'stocks', 'bonds', 'reits', 'crypto', 'property', 'mortgage', 'debt');--> statement-breakpoint
CREATE TYPE "public"."calculation_status" AS ENUM('running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."calculation_value_kind" AS ENUM('amount', 'rate', 'count', 'date', 'text', 'boolean');--> statement-breakpoint
CREATE TYPE "public"."capital_flow_kind" AS ENUM('personal_saving', 'debt_principal', 'external');--> statement-breakpoint
CREATE TYPE "public"."finance_command_status" AS ENUM('running', 'completed', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."financial_entity_kind" AS ENUM('person', 'household_pool', 'business', 'trust', 'other');--> statement-breakpoint
CREATE TYPE "public"."financial_record_kind" AS ENUM('balance', 'capital_flow', 'income', 'transfer', 'holding', 'price', 'exchange_rate');--> statement-breakpoint
CREATE TYPE "public"."flow_frequency" AS ENUM('weekly', 'monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TYPE "public"."household_role" AS ENUM('owner', 'editor', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."finance_liquidity_tier" AS ENUM('cash', 'liquid', 'illiquid');--> statement-breakpoint
CREATE TYPE "public"."membership_status" AS ENUM('invited', 'active', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."plan_record_kind" AS ENUM('account', 'account_expected_return', 'recurring_flow', 'planned_expenditure', 'household_settings');--> statement-breakpoint
CREATE TYPE "public"."finance_source_kind" AS ENUM('manual', 'legacy_json', 'file_import', 'provider', 'reference', 'derived');--> statement-breakpoint
CREATE TABLE "account_expected_return_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"annual_rate" numeric(20, 12) NOT NULL,
	CONSTRAINT "account_expected_return_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "account_expected_return_rate_check" CHECK ("account_expected_return_plan"."annual_rate" > -1)
);
--> statement-breakpoint
CREATE TABLE "account_ownership" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"percentage" numeric(9, 8) NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_ownership_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "account_ownership_period_check" CHECK ("account_ownership"."valid_to" is null or "account_ownership"."valid_to" >= "account_ownership"."valid_from"),
	CONSTRAINT "account_ownership_percentage_check" CHECK ("account_ownership"."percentage" > 0 and "account_ownership"."percentage" <= 1)
);
--> statement-breakpoint
CREATE TABLE "account_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"currency" char(3) NOT NULL,
	"asset_type" "finance_asset_type" NOT NULL,
	"liquidity" "finance_liquidity_tier" NOT NULL,
	"linked_account_id" uuid,
	"opened_on" date NOT NULL,
	"closed_on" date,
	CONSTRAINT "account_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "account_plan_currency_check" CHECK ("account_plan"."currency" in ('GBP', 'USD', 'EUR')),
	CONSTRAINT "account_plan_period_check" CHECK ("account_plan"."closed_on" is null or "account_plan"."closed_on" >= "account_plan"."opened_on")
);
--> statement-breakpoint
CREATE TABLE "balance_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"balance" numeric(24, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	CONSTRAINT "balance_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "balance_fact_currency_check" CHECK ("balance_fact"."currency" in ('GBP', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE TABLE "calculation_input" (
	"household_id" uuid NOT NULL,
	"calculation_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"financial_record_id" uuid,
	"plan_record_id" uuid,
	"input_sha256" char(64) NOT NULL,
	CONSTRAINT "calculation_input_household_id_calculation_id_ordinal_pk" PRIMARY KEY("household_id","calculation_id","ordinal"),
	CONSTRAINT "calculation_input_source_check" CHECK (num_nonnulls("calculation_input"."financial_record_id", "calculation_input"."plan_record_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "calculation_result_value" (
	"household_id" uuid NOT NULL,
	"calculation_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"key" text NOT NULL,
	"value_kind" "calculation_value_kind" NOT NULL,
	"numeric_value" numeric(30, 12),
	"text_value" text,
	"date_value" date,
	"boolean_value" boolean,
	"currency" char(3),
	CONSTRAINT "calculation_result_value_household_id_calculation_id_ordinal_pk" PRIMARY KEY("household_id","calculation_id","ordinal"),
	CONSTRAINT "calculation_result_value_one_value_check" CHECK (num_nonnulls("calculation_result_value"."numeric_value", "calculation_result_value"."text_value", "calculation_result_value"."date_value", "calculation_result_value"."boolean_value") = 1)
);
--> statement-breakpoint
CREATE TABLE "calculation_run" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"calculation_type" text NOT NULL,
	"algorithm_version" text NOT NULL,
	"household_revision" bigint NOT NULL,
	"as_of_date" date NOT NULL,
	"as_known_at" timestamp with time zone NOT NULL,
	"status" "calculation_status" NOT NULL,
	"output_sha256" char(64),
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "calculation_run_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "calculation_run_revision_check" CHECK ("calculation_run"."household_revision" >= 0),
	CONSTRAINT "calculation_run_sha256_check" CHECK ("calculation_run"."output_sha256" is null or "calculation_run"."output_sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "capital_flow_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	"flow_kind" "capital_flow_kind" NOT NULL,
	CONSTRAINT "capital_flow_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "capital_flow_fact_currency_check" CHECK ("capital_flow_fact"."currency" in ('GBP', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE TABLE "finance_command_receipt" (
	"household_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"actor_user_id" text NOT NULL,
	"operation" text NOT NULL,
	"request_sha256" char(64) NOT NULL,
	"expected_revision" bigint,
	"status" "finance_command_status" NOT NULL,
	"response_status" integer,
	"result_revision" bigint,
	"result_resource_type" text,
	"result_resource_id" uuid,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_command_receipt_household_id_idempotency_key_pk" PRIMARY KEY("household_id","idempotency_key"),
	CONSTRAINT "finance_command_receipt_request_sha256_check" CHECK ("finance_command_receipt"."request_sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "finance_command_receipt_lifetime_check" CHECK ("finance_command_receipt"."expires_at" >= "finance_command_receipt"."created_at" + interval '7 days')
);
--> statement-breakpoint
CREATE TABLE "exchange_rate_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"from_currency" char(3) NOT NULL,
	"to_currency" char(3) NOT NULL,
	"rate" numeric(20, 12) NOT NULL,
	CONSTRAINT "exchange_rate_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "exchange_rate_fact_value_check" CHECK ("exchange_rate_fact"."rate" > 0 and "exchange_rate_fact"."from_currency" in ('GBP', 'USD', 'EUR') and "exchange_rate_fact"."to_currency" in ('GBP', 'USD', 'EUR') and "exchange_rate_fact"."from_currency" <> "exchange_rate_fact"."to_currency")
);
--> statement-breakpoint
CREATE TABLE "fact_source" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"kind" "finance_source_kind" NOT NULL,
	"external_key" text,
	"label" text,
	"source_revision" text,
	"content_sha256" char(64),
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fact_source_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "fact_source_sha256_check" CHECK ("fact_source"."content_sha256" is null or "fact_source"."content_sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "financial_account" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_account_household_id_id_pk" PRIMARY KEY("household_id","id")
);
--> statement-breakpoint
CREATE TABLE "financial_entity" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"kind" "financial_entity_kind" NOT NULL,
	"name" text NOT NULL,
	"authenticated_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "financial_entity_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "financial_entity_name_not_blank_check" CHECK (btrim("financial_entity"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "financial_record" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"record_kind" "financial_record_kind" NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_id" uuid NOT NULL,
	"corrects_record_id" uuid,
	"is_void" boolean DEFAULT false NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_record_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "financial_record_period_check" CHECK ("financial_record"."valid_to" is null or "financial_record"."valid_to" >= "financial_record"."valid_from"),
	CONSTRAINT "financial_record_not_self_correction_check" CHECK ("financial_record"."corrects_record_id" is null or "financial_record"."corrects_record_id" <> "financial_record"."id")
);
--> statement-breakpoint
CREATE TABLE "holding_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"quantity" numeric(30, 12) NOT NULL,
	CONSTRAINT "holding_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "holding_fact_quantity_check" CHECK ("holding_fact"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "household" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "household_name_not_blank_check" CHECK (btrim("household"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "household_membership" (
	"household_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" "household_role" NOT NULL,
	"status" "membership_status" NOT NULL,
	"invited_by_user_id" text,
	"invited_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "household_membership_household_id_user_id_pk" PRIMARY KEY("household_id","user_id"),
	CONSTRAINT "household_membership_state_check" CHECK ((
    ("household_membership"."status" = 'invited' and "household_membership"."invited_at" is not null and "household_membership"."activated_at" is null and "household_membership"."revoked_at" is null)
    or ("household_membership"."status" = 'active' and "household_membership"."activated_at" is not null and "household_membership"."revoked_at" is null)
    or ("household_membership"."status" = 'revoked' and "household_membership"."revoked_at" is not null)
  ))
);
--> statement-breakpoint
CREATE TABLE "household_settings_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"base_currency" char(3) NOT NULL,
	"expected_annual_inflation" numeric(20, 12) NOT NULL,
	"target_net_worth" numeric(24, 8),
	"target_is_real" boolean DEFAULT false NOT NULL,
	"withdrawal_rate" numeric(20, 12) NOT NULL,
	"valuation_max_age_days" integer NOT NULL,
	CONSTRAINT "household_settings_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "household_settings_plan_values_check" CHECK ("household_settings_plan"."base_currency" in ('GBP', 'USD', 'EUR') and "household_settings_plan"."expected_annual_inflation" > -1 and ("household_settings_plan"."target_net_worth" is null or "household_settings_plan"."target_net_worth" > 0) and "household_settings_plan"."withdrawal_rate" > 0 and "household_settings_plan"."withdrawal_rate" <= 1 and "household_settings_plan"."valuation_max_age_days" >= 0)
);
--> statement-breakpoint
CREATE TABLE "household_state" (
	"household_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "household_state_revision_check" CHECK ("household_state"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "income_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	CONSTRAINT "income_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "income_fact_amount_check" CHECK ("income_fact"."amount" >= 0),
	CONSTRAINT "income_fact_currency_check" CHECK ("income_fact"."currency" in ('GBP', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE TABLE "financial_instrument" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"currency" char(3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_instrument_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "financial_instrument_currency_check" CHECK ("financial_instrument"."currency" in ('GBP', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE TABLE "plan_record" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"plan_kind" "plan_record_kind" NOT NULL,
	"logical_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"supersedes_plan_id" uuid,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_record_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "plan_record_version_check" CHECK ("plan_record"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "planned_expenditure_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	"due_on" date NOT NULL,
	"from_account_id" uuid NOT NULL,
	CONSTRAINT "planned_expenditure_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "planned_expenditure_plan_value_check" CHECK ("planned_expenditure_plan"."amount" > 0 and "planned_expenditure_plan"."currency" in ('GBP', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE TABLE "price_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"price" numeric(24, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	CONSTRAINT "price_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "price_fact_value_check" CHECK ("price_fact"."price" >= 0 and "price_fact"."currency" in ('GBP', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE TABLE "recurring_flow_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"from_account_id" uuid,
	"to_account_id" uuid,
	"amount" numeric(24, 8),
	"currency" char(3) NOT NULL,
	"formula_percent" numeric(20, 12),
	"formula_floor" numeric(24, 8),
	"frequency" "flow_frequency" NOT NULL,
	"start_on" date NOT NULL,
	"end_on" date,
	CONSTRAINT "recurring_flow_plan_household_id_plan_id_pk" PRIMARY KEY("household_id","plan_id"),
	CONSTRAINT "recurring_flow_plan_endpoint_check" CHECK ("recurring_flow_plan"."from_account_id" is not null or "recurring_flow_plan"."to_account_id" is not null),
	CONSTRAINT "recurring_flow_plan_amount_check" CHECK (("recurring_flow_plan"."amount" > 0 and "recurring_flow_plan"."formula_percent" is null and "recurring_flow_plan"."formula_floor" is null) or ("recurring_flow_plan"."amount" is null and "recurring_flow_plan"."formula_percent" > 0 and "recurring_flow_plan"."formula_percent" < 1 and "recurring_flow_plan"."formula_floor" >= 0)),
	CONSTRAINT "recurring_flow_plan_period_check" CHECK ("recurring_flow_plan"."end_on" is null or "recurring_flow_plan"."end_on" >= "recurring_flow_plan"."start_on")
);
--> statement-breakpoint
CREATE TABLE "transfer_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"from_account_id" uuid,
	"to_account_id" uuid,
	"amount" numeric(24, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	"received_amount" numeric(24, 8),
	"received_currency" char(3),
	"fee_amount" numeric(24, 8) DEFAULT '0' NOT NULL,
	"conversion_provider" text,
	CONSTRAINT "transfer_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "transfer_fact_endpoint_check" CHECK ("transfer_fact"."from_account_id" is not null or "transfer_fact"."to_account_id" is not null),
	CONSTRAINT "transfer_fact_amount_check" CHECK ("transfer_fact"."amount" > 0 and "transfer_fact"."fee_amount" >= 0),
	CONSTRAINT "transfer_fact_currency_check" CHECK ("transfer_fact"."currency" in ('GBP', 'USD', 'EUR') and ("transfer_fact"."received_currency" is null or "transfer_fact"."received_currency" in ('GBP', 'USD', 'EUR')))
);
--> statement-breakpoint
ALTER TABLE "account_expected_return_plan" ADD CONSTRAINT "account_expected_return_plan_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_expected_return_plan" ADD CONSTRAINT "account_expected_return_plan_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_ownership" ADD CONSTRAINT "account_ownership_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_ownership" ADD CONSTRAINT "account_ownership_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_ownership" ADD CONSTRAINT "account_ownership_household_id_entity_id_financial_entity_household_id_id_fk" FOREIGN KEY ("household_id","entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_plan" ADD CONSTRAINT "account_plan_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_plan" ADD CONSTRAINT "account_plan_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_plan" ADD CONSTRAINT "account_plan_household_id_linked_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","linked_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_fact" ADD CONSTRAINT "balance_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_fact" ADD CONSTRAINT "balance_fact_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_input" ADD CONSTRAINT "calculation_input_household_id_calculation_id_calculation_run_household_id_id_fk" FOREIGN KEY ("household_id","calculation_id") REFERENCES "public"."calculation_run"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_input" ADD CONSTRAINT "calculation_input_household_id_financial_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","financial_record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_input" ADD CONSTRAINT "calculation_input_household_id_plan_record_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_record_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_result_value" ADD CONSTRAINT "calculation_result_value_household_id_calculation_id_calculation_run_household_id_id_fk" FOREIGN KEY ("household_id","calculation_id") REFERENCES "public"."calculation_run"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_run" ADD CONSTRAINT "calculation_run_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capital_flow_fact" ADD CONSTRAINT "capital_flow_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capital_flow_fact" ADD CONSTRAINT "capital_flow_fact_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_command_receipt" ADD CONSTRAINT "finance_command_receipt_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_command_receipt" ADD CONSTRAINT "finance_command_receipt_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchange_rate_fact" ADD CONSTRAINT "exchange_rate_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_source" ADD CONSTRAINT "fact_source_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_source" ADD CONSTRAINT "fact_source_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_account" ADD CONSTRAINT "financial_account_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entity" ADD CONSTRAINT "financial_entity_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entity" ADD CONSTRAINT "financial_entity_authenticated_user_id_user_id_fk" FOREIGN KEY ("authenticated_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_record" ADD CONSTRAINT "financial_record_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_record" ADD CONSTRAINT "financial_record_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_record" ADD CONSTRAINT "financial_record_household_id_source_id_fact_source_household_id_id_fk" FOREIGN KEY ("household_id","source_id") REFERENCES "public"."fact_source"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holding_fact" ADD CONSTRAINT "holding_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holding_fact" ADD CONSTRAINT "holding_fact_household_id_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holding_fact" ADD CONSTRAINT "holding_fact_household_id_instrument_id_financial_instrument_household_id_id_fk" FOREIGN KEY ("household_id","instrument_id") REFERENCES "public"."financial_instrument"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household" ADD CONSTRAINT "household_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_membership" ADD CONSTRAINT "household_membership_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_membership" ADD CONSTRAINT "household_membership_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_membership" ADD CONSTRAINT "household_membership_invited_by_user_id_user_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_settings_plan" ADD CONSTRAINT "household_settings_plan_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_state" ADD CONSTRAINT "household_state_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_fact" ADD CONSTRAINT "income_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_instrument" ADD CONSTRAINT "financial_instrument_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_record" ADD CONSTRAINT "plan_record_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_record" ADD CONSTRAINT "plan_record_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_expenditure_plan" ADD CONSTRAINT "planned_expenditure_plan_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_expenditure_plan" ADD CONSTRAINT "planned_expenditure_plan_household_id_from_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","from_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_fact" ADD CONSTRAINT "price_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_fact" ADD CONSTRAINT "price_fact_household_id_instrument_id_financial_instrument_household_id_id_fk" FOREIGN KEY ("household_id","instrument_id") REFERENCES "public"."financial_instrument"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_household_id_from_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","from_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_flow_plan" ADD CONSTRAINT "recurring_flow_plan_household_id_to_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","to_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_fact" ADD CONSTRAINT "transfer_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_fact" ADD CONSTRAINT "transfer_fact_household_id_from_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","from_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_fact" ADD CONSTRAINT "transfer_fact_household_id_to_account_id_financial_account_household_id_id_fk" FOREIGN KEY ("household_id","to_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_ownership_period_uidx" ON "account_ownership" USING btree ("household_id","account_id","entity_id","valid_from");--> statement-breakpoint
CREATE UNIQUE INDEX "calculation_result_value_key_uidx" ON "calculation_result_value" USING btree ("household_id","calculation_id","key");--> statement-breakpoint
CREATE INDEX "finance_command_receipt_expiry_idx" ON "finance_command_receipt" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fact_source_external_uidx" ON "fact_source" USING btree ("household_id","kind","external_key","source_revision") WHERE "fact_source"."external_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "financial_record_one_correction_uidx" ON "financial_record" USING btree ("household_id","corrects_record_id") WHERE "financial_record"."corrects_record_id" is not null;--> statement-breakpoint
CREATE INDEX "financial_record_temporal_idx" ON "financial_record" USING btree ("household_id","record_kind","valid_from","accepted_at");--> statement-breakpoint
CREATE INDEX "household_created_by_user_idx" ON "household" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "household_membership_user_status_idx" ON "household_membership" USING btree ("user_id","status","household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_instrument_symbol_uidx" ON "financial_instrument" USING btree ("household_id","symbol","currency");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_record_logical_version_uidx" ON "plan_record" USING btree ("household_id","logical_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_record_one_successor_uidx" ON "plan_record" USING btree ("household_id","supersedes_plan_id") WHERE "plan_record"."supersedes_plan_id" is not null;--> statement-breakpoint
CREATE INDEX "plan_record_current_idx" ON "plan_record" USING btree ("household_id","plan_kind","logical_id","version" DESC NULLS LAST);
--> statement-breakpoint
ALTER TABLE "financial_record" ADD CONSTRAINT "financial_record_correction_fk" FOREIGN KEY ("household_id", "corrects_record_id") REFERENCES "financial_record" ("household_id", "id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "plan_record" ADD CONSTRAINT "plan_record_supersedes_fk" FOREIGN KEY ("household_id", "supersedes_plan_id") REFERENCES "plan_record" ("household_id", "id") ON DELETE restrict;
--> statement-breakpoint
CREATE FUNCTION reject_finance_history_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is immutable; create a correction or successor record', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER financial_record_immutable BEFORE UPDATE ON "financial_record"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER balance_fact_immutable BEFORE UPDATE ON "balance_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER capital_flow_fact_immutable BEFORE UPDATE ON "capital_flow_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER income_fact_immutable BEFORE UPDATE ON "income_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER transfer_fact_immutable BEFORE UPDATE ON "transfer_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER holding_fact_immutable BEFORE UPDATE ON "holding_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER price_fact_immutable BEFORE UPDATE ON "price_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER exchange_rate_fact_immutable BEFORE UPDATE ON "exchange_rate_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER plan_record_immutable BEFORE UPDATE ON "plan_record"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER account_plan_immutable BEFORE UPDATE ON "account_plan"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER account_expected_return_plan_immutable BEFORE UPDATE ON "account_expected_return_plan"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER recurring_flow_plan_immutable BEFORE UPDATE ON "recurring_flow_plan"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER planned_expenditure_plan_immutable BEFORE UPDATE ON "planned_expenditure_plan"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER household_settings_plan_immutable BEFORE UPDATE ON "household_settings_plan"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE FUNCTION enforce_finance_record_subtype() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  expected_kind financial_record_kind;
  actual_kind financial_record_kind;
BEGIN
  expected_kind := CASE TG_TABLE_NAME
    WHEN 'balance_fact' THEN 'balance'::financial_record_kind
    WHEN 'capital_flow_fact' THEN 'capital_flow'::financial_record_kind
    WHEN 'income_fact' THEN 'income'::financial_record_kind
    WHEN 'transfer_fact' THEN 'transfer'::financial_record_kind
    WHEN 'holding_fact' THEN 'holding'::financial_record_kind
    WHEN 'price_fact' THEN 'price'::financial_record_kind
    WHEN 'exchange_rate_fact' THEN 'exchange_rate'::financial_record_kind
  END;
  SELECT record_kind INTO actual_kind FROM financial_record
    WHERE household_id = NEW.household_id AND id = NEW.record_id;
  IF actual_kind IS DISTINCT FROM expected_kind THEN
    RAISE EXCEPTION '% requires a % financial record', TG_TABLE_NAME, expected_kind
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER balance_fact_kind BEFORE INSERT ON "balance_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER capital_flow_fact_kind BEFORE INSERT ON "capital_flow_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER income_fact_kind BEFORE INSERT ON "income_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER transfer_fact_kind BEFORE INSERT ON "transfer_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER holding_fact_kind BEFORE INSERT ON "holding_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER price_fact_kind BEFORE INSERT ON "price_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER exchange_rate_fact_kind BEFORE INSERT ON "exchange_rate_fact" FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
