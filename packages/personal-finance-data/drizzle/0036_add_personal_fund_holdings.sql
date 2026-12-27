CREATE TABLE "personal_fund_holding" (
	"user_id" text NOT NULL,
	"isin" text NOT NULL,
	"date" date NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text NOT NULL,
	"country" text,
	"sector" text,
	"weight" numeric(12, 10) NOT NULL,
	CONSTRAINT "personal_fund_holding_user_id_isin_ordinal_pk" PRIMARY KEY("user_id","isin","ordinal"),
	CONSTRAINT "personal_fund_weight_fraction" CHECK ("personal_fund_holding"."weight" > 0 and "personal_fund_holding"."weight" <= 1)
);
--> statement-breakpoint
ALTER TABLE "personal_fund_holding" ADD CONSTRAINT "personal_fund_holding_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;