ALTER TYPE "public"."plan_record_kind" ADD VALUE 'job_move_scenario';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'tax_position';--> statement-breakpoint
ALTER TYPE "public"."plan_record_kind" ADD VALUE 'fx_decision';--> statement-breakpoint
CREATE TABLE "fx_decision_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"selected_scenario_id" text NOT NULL,
	"rationale" text NOT NULL,
	"source_currency" text NOT NULL,
	"target_currency" text NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	"compared_at" timestamp with time zone NOT NULL,
	"amount" numeric NOT NULL,
	"expected_net_proceeds" numeric NOT NULL,
	"future_rate" numeric NOT NULL,
	"stress_rate" numeric NOT NULL,
	"staged_now_percentage" numeric NOT NULL,
	CONSTRAINT "fx_decision_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "fx_decision_rate" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"rate" numeric NOT NULL,
	"fixed_fee" numeric,
	"percentage_fee" numeric,
	CONSTRAINT "fx_decision_rate_pk" PRIMARY KEY("household_id","plan_id","kind"),
	CONSTRAINT "fx_decision_rate_kind_check" CHECK ("fx_decision_rate"."kind" in ('reference', 'quote'))
);
--> statement-breakpoint
CREATE TABLE "fx_decision_reconciliation" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"source_amount" numeric NOT NULL,
	"target_amount" numeric NOT NULL,
	"source_fees" numeric NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "fx_decision_reconciliation_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "job_move_current_role" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"employer" text NOT NULL,
	"currency" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"active_from" date NOT NULL,
	"active_to" date NOT NULL,
	"annual_take_home_pay" numeric NOT NULL,
	"base_gross_pay" numeric,
	"variable_gross_pay" numeric,
	"annual_employee_pension_contribution" numeric NOT NULL,
	"annual_employer_pension_contribution" numeric NOT NULL,
	CONSTRAINT "job_move_current_role_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "job_move_flow_link" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" text NOT NULL,
	"flow_id" text NOT NULL,
	CONSTRAINT "job_move_flow_link_pk" PRIMARY KEY("household_id","plan_id","ordinal"),
	CONSTRAINT "job_move_flow_kind_check" CHECK ("job_move_flow_link"."kind" in ('recurring', 'future'))
);
--> statement-breakpoint
CREATE TABLE "job_move_pension_policy" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"basis" text,
	"amount_pence" bigint,
	"maximum_amount_pence" bigint,
	"rate_basis_points" integer,
	"scheme_minimum_rate_basis_points" integer,
	"maximum_rate_basis_points" integer,
	CONSTRAINT "job_move_pension_policy_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "job_move_pension_tier" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"employee_rate_up_to_basis_points" integer NOT NULL,
	"match_ratio_basis_points" integer NOT NULL,
	CONSTRAINT "job_move_pension_tier_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "job_move_scenario_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"employment_status" text NOT NULL,
	"employer" text,
	"pay_frequency" text NOT NULL,
	"currency" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"employee_pension_method" text NOT NULL,
	"employee_pension_basis" text,
	"employer_pension_basis" text,
	"variable_pay_pension_treatment" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"transition_date" date NOT NULL,
	"role_start_date" date,
	"household_member_id" uuid,
	"destination_account_id" uuid,
	"pension_account_id" uuid,
	"base_gross_pay" numeric NOT NULL,
	"variable_gross_pay" numeric NOT NULL,
	"employee_pension_rate" numeric NOT NULL,
	"employer_pension_rate" numeric NOT NULL,
	"annual_pensionable_pay" numeric,
	"annual_employee_pension_override" numeric,
	"annual_employer_pension_override" numeric,
	"annual_employer_national_insurance_saving" numeric,
	"annual_employer_national_insurance_saving_contribution" numeric,
	"annual_take_home_override" numeric,
	"annual_spending_override" numeric,
	CONSTRAINT "job_move_scenario_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "tax_contribution_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"member_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"pension_method" text,
	"corrects_id" text,
	"date" date NOT NULL,
	"amount_pence" bigint NOT NULL,
	"employer_contribution" boolean,
	"evidence_kind" text NOT NULL,
	"evidence_timing" text,
	"evidence_source_record_id" text NOT NULL,
	"evidence_detail" text NOT NULL,
	CONSTRAINT "tax_contribution_plan_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "tax_disposal_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"member_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"id" text NOT NULL,
	"corrects_id" text,
	"date" date NOT NULL,
	"proceeds_pence" bigint NOT NULL,
	"allowable_cost_pence" bigint NOT NULL,
	"losses_applied_pence" bigint NOT NULL,
	"claims_relief" boolean NOT NULL,
	"evidence_kind" text NOT NULL,
	"evidence_timing" text,
	"evidence_source_record_id" text NOT NULL,
	"evidence_detail" text NOT NULL,
	CONSTRAINT "tax_disposal_plan_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "tax_income_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"member_id" uuid NOT NULL,
	"account_id" uuid,
	"id" text NOT NULL,
	"employment_id" text,
	"kind" text NOT NULL,
	"corrects_id" text,
	"date" date NOT NULL,
	"amount_pence" bigint NOT NULL,
	"evidence_kind" text NOT NULL,
	"evidence_timing" text,
	"evidence_source_record_id" text NOT NULL,
	"evidence_detail" text NOT NULL,
	CONSTRAINT "tax_income_plan_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "tax_position_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	CONSTRAINT "tax_position_plan_pk" PRIMARY KEY("household_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "tax_profile_plan" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"member_id" uuid NOT NULL,
	"jurisdiction" text NOT NULL,
	"residence" text NOT NULL,
	"national_insurance_category" text NOT NULL,
	"has_taxable_benefits" boolean NOT NULL,
	"is_company_director" boolean NOT NULL,
	"flexibly_accessed_pension" boolean NOT NULL,
	"evidence_kind" text NOT NULL,
	"evidence_timing" text,
	"evidence_source_record_id" text NOT NULL,
	"evidence_detail" text NOT NULL,
	CONSTRAINT "tax_profile_plan_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "tax_unsupported_case" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"code" text NOT NULL,
	"detail" text NOT NULL,
	CONSTRAINT "tax_unsupported_case_pk" PRIMARY KEY("household_id","plan_id","ordinal")
);
--> statement-breakpoint
ALTER TABLE "fx_decision_plan" ADD CONSTRAINT "fx_decision_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_decision_rate" ADD CONSTRAINT "fx_decision_rate_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."fx_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_decision_reconciliation" ADD CONSTRAINT "fx_decision_reconciliation_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."fx_decision_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_current_role" ADD CONSTRAINT "job_move_current_role_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."job_move_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_flow_link" ADD CONSTRAINT "job_move_flow_link_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."job_move_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_pension_policy" ADD CONSTRAINT "job_move_pension_policy_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."job_move_scenario_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_pension_tier" ADD CONSTRAINT "job_move_pension_tier_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."job_move_pension_policy"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_scenario_plan" ADD CONSTRAINT "job_move_scenario_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_scenario_plan" ADD CONSTRAINT "job_move_scenario_plan_household_member_id_fk" FOREIGN KEY ("household_id","household_member_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_scenario_plan" ADD CONSTRAINT "job_move_scenario_plan_destination_account_id_fk" FOREIGN KEY ("household_id","destination_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_move_scenario_plan" ADD CONSTRAINT "job_move_scenario_plan_pension_account_id_fk" FOREIGN KEY ("household_id","pension_account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_contribution_plan" ADD CONSTRAINT "tax_contribution_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."tax_position_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_contribution_plan" ADD CONSTRAINT "tax_contribution_plan_member_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_contribution_plan" ADD CONSTRAINT "tax_contribution_plan_account_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_disposal_plan" ADD CONSTRAINT "tax_disposal_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."tax_position_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_disposal_plan" ADD CONSTRAINT "tax_disposal_plan_member_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_disposal_plan" ADD CONSTRAINT "tax_disposal_plan_account_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_income_plan" ADD CONSTRAINT "tax_income_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."tax_position_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_income_plan" ADD CONSTRAINT "tax_income_plan_member_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_income_plan" ADD CONSTRAINT "tax_income_plan_account_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."financial_account"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_position_plan" ADD CONSTRAINT "tax_position_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_profile_plan" ADD CONSTRAINT "tax_profile_plan_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."tax_position_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_profile_plan" ADD CONSTRAINT "tax_profile_plan_member_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_unsupported_case" ADD CONSTRAINT "tax_unsupported_case_parent_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."tax_position_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;