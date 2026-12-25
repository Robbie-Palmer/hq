ALTER TABLE "finance_auth_rate_limit" ADD COLUMN "id" text;--> statement-breakpoint
UPDATE "finance_auth_rate_limit" SET "id" = "key";--> statement-breakpoint
ALTER TABLE "finance_auth_rate_limit" ALTER COLUMN "id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_auth_rate_limit" DROP CONSTRAINT "finance_auth_rate_limit_pkey";--> statement-breakpoint
ALTER TABLE "finance_auth_rate_limit" ADD CONSTRAINT "finance_auth_rate_limit_pkey" PRIMARY KEY("id");--> statement-breakpoint
ALTER TABLE "finance_auth_rate_limit" ADD CONSTRAINT "finance_auth_rate_limit_key_unique" UNIQUE("key");
