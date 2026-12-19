ALTER TABLE "finance_command_receipt" ADD COLUMN "result_external_key" text;--> statement-breakpoint
ALTER TABLE "financial_account" ADD COLUMN "external_key" text;--> statement-breakpoint
ALTER TABLE "plan_record" ADD COLUMN "external_key" text;--> statement-breakpoint
ALTER TABLE "transfer_fact" ADD COLUMN "external_key" text;--> statement-breakpoint
UPDATE "financial_account" SET "external_key" = "id"::text;--> statement-breakpoint
UPDATE "plan_record" SET "external_key" = "logical_id"::text WHERE "plan_kind" IN ('account', 'recurring_flow');--> statement-breakpoint
UPDATE "transfer_fact" SET "external_key" = "record_id"::text;--> statement-breakpoint
UPDATE "finance_command_receipt"
SET "result_external_key" = "result_resource_id"::text
WHERE "result_resource_type" IN ('account', 'transfer') AND "result_resource_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "financial_account" ALTER COLUMN "external_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "transfer_fact" ALTER COLUMN "external_key" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "financial_account_external_key_uidx" ON "financial_account" USING btree ("household_id","external_key");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_record_external_version_uidx" ON "plan_record" USING btree ("household_id","plan_kind","external_key","version") WHERE "plan_record"."external_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_fact_external_key_uidx" ON "transfer_fact" USING btree ("household_id","external_key");--> statement-breakpoint
ALTER TABLE "finance_command_receipt" ADD CONSTRAINT "finance_command_receipt_external_key_check" CHECK ("finance_command_receipt"."result_external_key" is null or btrim("finance_command_receipt"."result_external_key") <> '');--> statement-breakpoint
ALTER TABLE "financial_account" ADD CONSTRAINT "financial_account_external_key_not_blank_check" CHECK (btrim("financial_account"."external_key") <> '');--> statement-breakpoint
ALTER TABLE "plan_record" ADD CONSTRAINT "plan_record_external_key_check" CHECK ("plan_record"."external_key" is null or btrim("plan_record"."external_key") <> '');--> statement-breakpoint
ALTER TABLE "transfer_fact" ADD CONSTRAINT "transfer_fact_external_key_not_blank_check" CHECK (btrim("transfer_fact"."external_key") <> '');
