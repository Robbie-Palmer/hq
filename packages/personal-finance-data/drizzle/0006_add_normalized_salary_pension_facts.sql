CREATE TYPE "public"."employer_pension_policy_kind" AS ENUM('none', 'unknown', 'explicit-amount', 'flat-rate', 'matching');--> statement-breakpoint
CREATE TYPE "public"."salary_amount_kind" AS ENUM('annualSalary', 'periodPay');--> statement-breakpoint
CREATE TYPE "public"."salary_pay_frequency" AS ENUM('weekly', 'fortnightly', 'fourWeekly', 'monthly', 'quarterly', 'annual', 'irregular');--> statement-breakpoint
CREATE TYPE "public"."salary_pension_arrangement" AS ENUM('salarySacrifice', 'netPay', 'reliefAtSource', 'none', 'other', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."salary_pension_basis" AS ENUM('grossPay', 'qualifyingEarnings', 'pensionablePay', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."salary_pension_party" AS ENUM('employee', 'employer');--> statement-breakpoint
CREATE TYPE "public"."workplace_pension_basis" AS ENUM('gross-pay', 'qualifying-earnings', 'pensionable-pay');--> statement-breakpoint
ALTER TYPE "public"."financial_record_kind" ADD VALUE 'salary' BEFORE 'transfer';--> statement-breakpoint
CREATE TABLE "salary_employer_pension_matching_tier_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"employee_rate_up_to_basis_points" integer NOT NULL,
	"match_ratio_basis_points" integer NOT NULL,
	CONSTRAINT "salary_pension_matching_tier_pk" PRIMARY KEY("household_id","record_id","ordinal"),
	CONSTRAINT "salary_employer_pension_matching_tier_values_check" CHECK ("salary_employer_pension_matching_tier_fact"."ordinal" >= 0 and "salary_employer_pension_matching_tier_fact"."employee_rate_up_to_basis_points" >= 0 and "salary_employer_pension_matching_tier_fact"."employee_rate_up_to_basis_points" <= 10000 and "salary_employer_pension_matching_tier_fact"."match_ratio_basis_points" >= 0 and "salary_employer_pension_matching_tier_fact"."match_ratio_basis_points" <= 100000)
);
--> statement-breakpoint
CREATE TABLE "salary_employer_pension_policy_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"kind" "employer_pension_policy_kind" NOT NULL,
	"basis" "workplace_pension_basis",
	"amount_pence" bigint,
	"rate_basis_points" integer,
	"scheme_minimum_rate_basis_points" integer,
	"maximum_rate_basis_points" integer,
	"maximum_amount_pence" bigint,
	CONSTRAINT "salary_employer_pension_policy_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "salary_employer_pension_policy_values_check" CHECK (
    ("salary_employer_pension_policy_fact"."amount_pence" is null or "salary_employer_pension_policy_fact"."amount_pence" >= 0)
    and ("salary_employer_pension_policy_fact"."rate_basis_points" is null or ("salary_employer_pension_policy_fact"."rate_basis_points" >= 0 and "salary_employer_pension_policy_fact"."rate_basis_points" <= 10000))
    and ("salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points" is null or ("salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points" >= 0 and "salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points" <= 10000))
    and ("salary_employer_pension_policy_fact"."maximum_rate_basis_points" is null or ("salary_employer_pension_policy_fact"."maximum_rate_basis_points" >= 0 and "salary_employer_pension_policy_fact"."maximum_rate_basis_points" <= 10000))
    and ("salary_employer_pension_policy_fact"."maximum_amount_pence" is null or "salary_employer_pension_policy_fact"."maximum_amount_pence" >= 0)
  ),
	CONSTRAINT "salary_employer_pension_policy_shape_check" CHECK (
    ("salary_employer_pension_policy_fact"."kind" in ('none', 'unknown') and num_nonnulls("salary_employer_pension_policy_fact"."basis", "salary_employer_pension_policy_fact"."amount_pence", "salary_employer_pension_policy_fact"."rate_basis_points", "salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points", "salary_employer_pension_policy_fact"."maximum_rate_basis_points", "salary_employer_pension_policy_fact"."maximum_amount_pence") = 0)
    or ("salary_employer_pension_policy_fact"."kind" = 'explicit-amount' and "salary_employer_pension_policy_fact"."amount_pence" is not null and num_nonnulls("salary_employer_pension_policy_fact"."basis", "salary_employer_pension_policy_fact"."rate_basis_points", "salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points", "salary_employer_pension_policy_fact"."maximum_rate_basis_points", "salary_employer_pension_policy_fact"."maximum_amount_pence") = 0)
    or ("salary_employer_pension_policy_fact"."kind" = 'flat-rate' and "salary_employer_pension_policy_fact"."basis" is not null and "salary_employer_pension_policy_fact"."rate_basis_points" is not null and "salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points" is not null and "salary_employer_pension_policy_fact"."amount_pence" is null)
    or ("salary_employer_pension_policy_fact"."kind" = 'matching' and "salary_employer_pension_policy_fact"."basis" is not null and "salary_employer_pension_policy_fact"."scheme_minimum_rate_basis_points" is not null and "salary_employer_pension_policy_fact"."amount_pence" is null and "salary_employer_pension_policy_fact"."rate_basis_points" is null)
  )
);
--> statement-breakpoint
CREATE TABLE "salary_employment" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"external_key" text NOT NULL,
	"person_name" text NOT NULL,
	"employer_name" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_employment_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "salary_employment_values_check" CHECK (btrim("salary_employment"."external_key") <> '' and btrim("salary_employment"."person_name") <> '' and btrim("salary_employment"."employer_name") <> '' and btrim("salary_employment"."jurisdiction") <> '')
);
--> statement-breakpoint
CREATE TABLE "salary_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"external_key" text NOT NULL,
	"currency" char(3) NOT NULL,
	"effective_start" date NOT NULL,
	"effective_end" date,
	"pay_frequency" "salary_pay_frequency" NOT NULL,
	"amount_kind" "salary_amount_kind" NOT NULL,
	"work_fraction" numeric(9, 8),
	"gross_pay" numeric(24, 8),
	"base_salary" numeric(24, 8),
	"variable_pay" numeric(24, 8),
	"pensionable_pay" numeric(24, 8),
	"taxable_pay" numeric(24, 8),
	"take_home_pay" numeric(24, 8),
	"observed_income_tax" numeric(24, 8),
	"observed_employee_national_insurance" numeric(24, 8),
	"other_deductions" numeric(24, 8),
	"other_taxable_income" numeric(24, 8),
	"tax_code" text,
	"national_insurance_category" text,
	"is_company_director" boolean,
	"source_row" integer,
	CONSTRAINT "salary_fact_household_id_record_id_pk" PRIMARY KEY("household_id","record_id"),
	CONSTRAINT "salary_fact_currency_check" CHECK ("salary_fact"."currency" in ('GBP', 'USD', 'EUR')),
	CONSTRAINT "salary_fact_period_check" CHECK ("salary_fact"."effective_end" is null or "salary_fact"."effective_end" >= "salary_fact"."effective_start"),
	CONSTRAINT "salary_fact_work_fraction_check" CHECK ("salary_fact"."work_fraction" is null or ("salary_fact"."work_fraction" > 0 and "salary_fact"."work_fraction" <= 1)),
	CONSTRAINT "salary_fact_pay_check" CHECK (("salary_fact"."gross_pay" is not null and "salary_fact"."gross_pay" > 0) or ("salary_fact"."take_home_pay" is not null and "salary_fact"."take_home_pay" >= 0)),
	CONSTRAINT "salary_fact_nonnegative_values_check" CHECK (
    ("salary_fact"."base_salary" is null or "salary_fact"."base_salary" >= 0)
    and ("salary_fact"."variable_pay" is null or "salary_fact"."variable_pay" >= 0)
    and ("salary_fact"."pensionable_pay" is null or "salary_fact"."pensionable_pay" >= 0)
    and ("salary_fact"."taxable_pay" is null or "salary_fact"."taxable_pay" >= 0)
    and ("salary_fact"."take_home_pay" is null or "salary_fact"."take_home_pay" >= 0)
    and ("salary_fact"."observed_income_tax" is null or "salary_fact"."observed_income_tax" >= 0)
    and ("salary_fact"."observed_employee_national_insurance" is null or "salary_fact"."observed_employee_national_insurance" >= 0)
    and ("salary_fact"."other_deductions" is null or "salary_fact"."other_deductions" >= 0)
    and ("salary_fact"."other_taxable_income" is null or "salary_fact"."other_taxable_income" >= 0)
  ),
	CONSTRAINT "salary_fact_text_check" CHECK (btrim("salary_fact"."external_key") <> '' and ("salary_fact"."tax_code" is null or btrim("salary_fact"."tax_code") <> '') and ("salary_fact"."national_insurance_category" is null or btrim("salary_fact"."national_insurance_category") <> '')),
	CONSTRAINT "salary_fact_source_row_check" CHECK ("salary_fact"."source_row" is null or "salary_fact"."source_row" > 0)
);
--> statement-breakpoint
CREATE TABLE "salary_pension_contribution_fact" (
	"household_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"party" "salary_pension_party" NOT NULL,
	"arrangement" "salary_pension_arrangement" NOT NULL,
	"amount" numeric(24, 8),
	"rate" numeric(20, 12),
	"basis" "salary_pension_basis" NOT NULL,
	"effective_start" date,
	"effective_end" date,
	CONSTRAINT "salary_pension_contribution_fact_household_id_record_id_party_pk" PRIMARY KEY("household_id","record_id","party"),
	CONSTRAINT "salary_pension_contribution_value_check" CHECK (
    num_nonnulls("salary_pension_contribution_fact"."amount", "salary_pension_contribution_fact"."rate") <= 1
    and ("salary_pension_contribution_fact"."amount" is null or "salary_pension_contribution_fact"."amount" >= 0)
    and ("salary_pension_contribution_fact"."rate" is null or ("salary_pension_contribution_fact"."rate" >= 0 and "salary_pension_contribution_fact"."rate" <= 1))
  ),
	CONSTRAINT "salary_pension_contribution_period_check" CHECK ("salary_pension_contribution_fact"."effective_end" is null or "salary_pension_contribution_fact"."effective_start" is null or "salary_pension_contribution_fact"."effective_end" >= "salary_pension_contribution_fact"."effective_start")
);
--> statement-breakpoint
ALTER TABLE "salary_employer_pension_matching_tier_fact" ADD CONSTRAINT "salary_pension_matching_tier_policy_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."salary_employer_pension_policy_fact"("household_id","record_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_employer_pension_policy_fact" ADD CONSTRAINT "salary_employer_pension_policy_fact_household_id_record_id_salary_fact_household_id_record_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."salary_fact"("household_id","record_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_employment" ADD CONSTRAINT "salary_employment_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_fact" ADD CONSTRAINT "salary_fact_household_id_record_id_financial_record_household_id_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."financial_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_fact" ADD CONSTRAINT "salary_fact_household_id_employment_id_salary_employment_household_id_id_fk" FOREIGN KEY ("household_id","employment_id") REFERENCES "public"."salary_employment"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_pension_contribution_fact" ADD CONSTRAINT "salary_pension_contribution_fact_household_id_record_id_salary_fact_household_id_record_id_fk" FOREIGN KEY ("household_id","record_id") REFERENCES "public"."salary_fact"("household_id","record_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "salary_employment_external_key_uidx" ON "salary_employment" USING btree ("household_id","external_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "salary_fact_external_key_uidx" ON "salary_fact" USING btree ("household_id","external_key");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION enforce_finance_record_subtype() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  expected_kind financial_record_kind;
  actual_kind financial_record_kind;
  target_record_id uuid;
  corrected_kind financial_record_kind;
BEGIN
  expected_kind := CASE TG_TABLE_NAME
    WHEN 'balance_fact' THEN 'balance'::financial_record_kind
    WHEN 'capital_flow_fact' THEN 'capital_flow'::financial_record_kind
    WHEN 'income_fact' THEN 'income'::financial_record_kind
    WHEN 'salary_fact' THEN 'salary'::financial_record_kind
    WHEN 'transfer_fact' THEN 'transfer'::financial_record_kind
    WHEN 'holding_fact' THEN 'holding'::financial_record_kind
    WHEN 'price_fact' THEN 'price'::financial_record_kind
    WHEN 'exchange_rate_fact' THEN 'exchange_rate'::financial_record_kind
  END;
  SELECT record_kind, financial_record.corrects_record_id
    INTO actual_kind, target_record_id FROM financial_record
    WHERE household_id = NEW.household_id AND id = NEW.record_id;
  IF actual_kind IS DISTINCT FROM expected_kind THEN
    RAISE EXCEPTION '% requires a % financial record', TG_TABLE_NAME, expected_kind
      USING ERRCODE = '23514';
  END IF;
  IF target_record_id IS NOT NULL THEN
    SELECT record_kind INTO corrected_kind FROM financial_record
      WHERE household_id = NEW.household_id AND id = target_record_id;
    IF corrected_kind IS DISTINCT FROM expected_kind THEN
      RAISE EXCEPTION '% cannot correct a % financial record', TG_TABLE_NAME, corrected_kind
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER salary_fact_kind BEFORE INSERT ON "salary_fact"
FOR EACH ROW EXECUTE FUNCTION enforce_finance_record_subtype();
--> statement-breakpoint
CREATE TRIGGER salary_employment_immutable BEFORE UPDATE ON "salary_employment"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER salary_fact_immutable BEFORE UPDATE ON "salary_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER salary_pension_contribution_fact_immutable BEFORE UPDATE ON "salary_pension_contribution_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER salary_employer_pension_policy_fact_immutable BEFORE UPDATE ON "salary_employer_pension_policy_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE TRIGGER salary_employer_pension_matching_tier_fact_immutable BEFORE UPDATE ON "salary_employer_pension_matching_tier_fact"
FOR EACH ROW EXECUTE FUNCTION reject_finance_history_update();
--> statement-breakpoint
CREATE FUNCTION enforce_salary_employer_pension_tiers() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_household_id uuid;
  target_record_id uuid;
  policy_kind employer_pension_policy_kind;
  tier_count integer;
  has_non_increasing_tiers boolean;
BEGIN
  target_household_id := COALESCE(NEW.household_id, OLD.household_id);
  target_record_id := COALESCE(NEW.record_id, OLD.record_id);

  SELECT kind INTO policy_kind
  FROM salary_employer_pension_policy_fact
  WHERE household_id = target_household_id AND record_id = target_record_id;

  IF policy_kind IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::integer INTO tier_count
  FROM salary_employer_pension_matching_tier_fact
  WHERE household_id = target_household_id AND record_id = target_record_id;

  IF policy_kind = 'matching' THEN
    IF tier_count = 0 THEN
      RAISE EXCEPTION 'matching employer pension policy requires at least one tier'
        USING ERRCODE = '23514';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM (
        SELECT employee_rate_up_to_basis_points,
          lag(employee_rate_up_to_basis_points) OVER (ORDER BY ordinal) AS previous_rate
        FROM salary_employer_pension_matching_tier_fact
        WHERE household_id = target_household_id AND record_id = target_record_id
      ) ordered_tiers
      WHERE previous_rate IS NOT NULL
        AND employee_rate_up_to_basis_points <= previous_rate
    ) INTO has_non_increasing_tiers;

    IF has_non_increasing_tiers THEN
      RAISE EXCEPTION 'matching employer pension policy tiers must increase by employee rate'
        USING ERRCODE = '23514';
    END IF;
  ELSIF tier_count <> 0 THEN
    RAISE EXCEPTION '% employer pension policy cannot have matching tiers', policy_kind
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER salary_employer_pension_policy_tiers_valid
AFTER INSERT OR UPDATE OR DELETE ON "salary_employer_pension_policy_fact"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION enforce_salary_employer_pension_tiers();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER salary_employer_pension_matching_tiers_valid
AFTER INSERT OR UPDATE OR DELETE ON "salary_employer_pension_matching_tier_fact"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION enforce_salary_employer_pension_tiers();
