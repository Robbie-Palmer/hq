CREATE TABLE "personal_fund_disclosure_revision" (
	"user_id" text NOT NULL,
	"isin" text NOT NULL,
	"generation" uuid NOT NULL,
	CONSTRAINT "personal_fund_disclosure_revision_user_id_isin_pk" PRIMARY KEY("user_id","isin")
);
--> statement-breakpoint
ALTER TABLE "personal_fund_disclosure_revision" ADD CONSTRAINT "personal_fund_disclosure_revision_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;