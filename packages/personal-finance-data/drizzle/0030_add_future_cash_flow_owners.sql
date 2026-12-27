CREATE TABLE "future_cash_flow_owner" (
	"household_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"share" numeric NOT NULL,
	CONSTRAINT "future_cash_flow_owner_pk" PRIMARY KEY("household_id","plan_id","entity_id"),
	CONSTRAINT "future_cash_flow_owner_share_check" CHECK ("future_cash_flow_owner"."share" > 0 and "future_cash_flow_owner"."share" <= 1)
);
--> statement-breakpoint
ALTER TABLE "future_cash_flow_owner" ADD CONSTRAINT "future_cash_flow_owner_plan_fk" FOREIGN KEY ("household_id","plan_id") REFERENCES "public"."future_cash_flow_plan"("household_id","plan_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "future_cash_flow_owner" ADD CONSTRAINT "future_cash_flow_owner_entity_fk" FOREIGN KEY ("household_id","entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "future_cash_flow_owner_order_uidx" ON "future_cash_flow_owner" USING btree ("household_id","plan_id","ordinal");