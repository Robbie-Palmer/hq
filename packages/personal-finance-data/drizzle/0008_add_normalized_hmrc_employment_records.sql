CREATE TABLE "hmrc_employment_label" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"external_key" text NOT NULL,
	"member_entity_id" uuid NOT NULL,
	"tax_year" char(7) NOT NULL,
	"paye_reference" text NOT NULL,
	"label" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"corrects_label_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hmrc_employment_label_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "hmrc_employment_label_external_key_check" CHECK (btrim("hmrc_employment_label"."external_key") <> ''),
	CONSTRAINT "hmrc_employment_label_tax_year_check" CHECK ("hmrc_employment_label"."tax_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "hmrc_employment_label_paye_check" CHECK (btrim("hmrc_employment_label"."paye_reference") <> ''),
	CONSTRAINT "hmrc_employment_label_value_check" CHECK (btrim("hmrc_employment_label"."label") <> '' and char_length("hmrc_employment_label"."label") <= 120),
	CONSTRAINT "hmrc_employment_label_not_self_correction_check" CHECK ("hmrc_employment_label"."corrects_label_id" is null or "hmrc_employment_label"."corrects_label_id" <> "hmrc_employment_label"."id")
);
--> statement-breakpoint
CREATE TABLE "hmrc_employment_observation" (
	"household_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"external_key" text NOT NULL,
	"member_entity_id" uuid NOT NULL,
	"tax_year" char(7) NOT NULL,
	"paye_reference" text NOT NULL,
	"observed_taxable_pay" numeric(24, 2),
	"observed_income_tax" numeric(24, 2),
	"accepted_at" timestamp with time zone NOT NULL,
	"corrects_observation_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hmrc_employment_observation_household_id_id_pk" PRIMARY KEY("household_id","id"),
	CONSTRAINT "hmrc_employment_observation_external_key_check" CHECK (btrim("hmrc_employment_observation"."external_key") <> ''),
	CONSTRAINT "hmrc_employment_observation_tax_year_check" CHECK ("hmrc_employment_observation"."tax_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "hmrc_employment_observation_paye_check" CHECK (btrim("hmrc_employment_observation"."paye_reference") <> ''),
	CONSTRAINT "hmrc_employment_observation_amount_check" CHECK (("hmrc_employment_observation"."observed_taxable_pay" is not null or "hmrc_employment_observation"."observed_income_tax" is not null) and ("hmrc_employment_observation"."observed_taxable_pay" is null or "hmrc_employment_observation"."observed_taxable_pay" >= 0) and ("hmrc_employment_observation"."observed_income_tax" is null or "hmrc_employment_observation"."observed_income_tax" >= 0)),
	CONSTRAINT "hmrc_employment_observation_not_self_correction_check" CHECK ("hmrc_employment_observation"."corrects_observation_id" is null or "hmrc_employment_observation"."corrects_observation_id" <> "hmrc_employment_observation"."id")
);
--> statement-breakpoint
CREATE TABLE "hmrc_employment_observation_source" (
	"household_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"api" text NOT NULL,
	"version" text NOT NULL,
	"fingerprint" char(64) NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"object_path" text NOT NULL,
	CONSTRAINT "hmrc_observation_source_pk" PRIMARY KEY("household_id","observation_id","ordinal"),
	CONSTRAINT "hmrc_employment_observation_source_ordinal_check" CHECK ("hmrc_employment_observation_source"."ordinal" >= 0),
	CONSTRAINT "hmrc_employment_observation_source_api_check" CHECK (("hmrc_employment_observation_source"."api" = 'individual-income' and "hmrc_employment_observation_source"."version" = '1.2') or ("hmrc_employment_observation_source"."api" = 'individual-tax' and "hmrc_employment_observation_source"."version" = '1.1')),
	CONSTRAINT "hmrc_employment_observation_source_fingerprint_check" CHECK ("hmrc_employment_observation_source"."fingerprint" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "hmrc_employment_observation_source_path_check" CHECK (btrim("hmrc_employment_observation_source"."object_path") <> '')
);
--> statement-breakpoint
ALTER TABLE "financial_entity" ADD COLUMN "external_key" text;--> statement-breakpoint
UPDATE "financial_entity" AS "entity"
SET "external_key" = 'primary'
FROM "household"
WHERE "household"."id" = "entity"."household_id"
	AND "household"."created_by_user_id" = "entity"."authenticated_user_id";--> statement-breakpoint
ALTER TABLE "hmrc_employment_label" ADD CONSTRAINT "hmrc_employment_label_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_label" ADD CONSTRAINT "hmrc_employment_label_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_label" ADD CONSTRAINT "hmrc_employment_label_household_id_member_entity_id_financial_entity_household_id_id_fk" FOREIGN KEY ("household_id","member_entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_label" ADD CONSTRAINT "hmrc_employment_label_household_id_corrects_label_id_hmrc_employment_label_household_id_id_fk" FOREIGN KEY ("household_id","corrects_label_id") REFERENCES "public"."hmrc_employment_label"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_observation" ADD CONSTRAINT "hmrc_employment_observation_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_observation" ADD CONSTRAINT "hmrc_employment_observation_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_observation" ADD CONSTRAINT "hmrc_employment_observation_household_id_member_entity_id_financial_entity_household_id_id_fk" FOREIGN KEY ("household_id","member_entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_observation" ADD CONSTRAINT "hmrc_employment_observation_household_id_corrects_observation_id_hmrc_employment_observation_household_id_id_fk" FOREIGN KEY ("household_id","corrects_observation_id") REFERENCES "public"."hmrc_employment_observation"("household_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hmrc_employment_observation_source" ADD CONSTRAINT "hmrc_observation_source_observation_fk" FOREIGN KEY ("household_id","observation_id") REFERENCES "public"."hmrc_employment_observation"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hmrc_employment_label_external_uidx" ON "hmrc_employment_label" USING btree ("household_id","external_key");--> statement-breakpoint
CREATE UNIQUE INDEX "hmrc_employment_label_one_correction_uidx" ON "hmrc_employment_label" USING btree ("household_id","corrects_label_id") WHERE "hmrc_employment_label"."corrects_label_id" is not null;--> statement-breakpoint
CREATE INDEX "hmrc_employment_label_series_idx" ON "hmrc_employment_label" USING btree ("household_id","member_entity_id","tax_year","paye_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "hmrc_employment_observation_external_uidx" ON "hmrc_employment_observation" USING btree ("household_id","external_key");--> statement-breakpoint
CREATE UNIQUE INDEX "hmrc_employment_observation_one_correction_uidx" ON "hmrc_employment_observation" USING btree ("household_id","corrects_observation_id") WHERE "hmrc_employment_observation"."corrects_observation_id" is not null;--> statement-breakpoint
CREATE INDEX "hmrc_employment_observation_series_idx" ON "hmrc_employment_observation" USING btree ("household_id","member_entity_id","tax_year","paye_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_entity_external_key_uidx" ON "financial_entity" USING btree ("household_id","external_key") WHERE "financial_entity"."external_key" is not null;--> statement-breakpoint
ALTER TABLE "financial_entity" ADD CONSTRAINT "financial_entity_external_key_check" CHECK ("financial_entity"."external_key" is null or btrim("financial_entity"."external_key") <> '');
