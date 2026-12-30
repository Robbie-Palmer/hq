ALTER TYPE "public"."plan_record_kind" ADD VALUE 'account_ownership';--> statement-breakpoint
DROP INDEX "account_ownership_period_uidx";--> statement-breakpoint
ALTER TABLE "account_ownership" ADD COLUMN "plan_id" uuid;--> statement-breakpoint
ALTER TABLE "account_ownership" ADD CONSTRAINT "account_ownership_household_id_plan_id_plan_record_household_id_id_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."plan_record"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_ownership_plan_entity_uidx" ON "account_ownership" USING btree ("household_id","plan_id","entity_id") WHERE "account_ownership"."plan_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "account_ownership_period_uidx" ON "account_ownership" USING btree ("household_id","account_id","entity_id","valid_from") WHERE "account_ownership"."plan_id" is null;