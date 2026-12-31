CREATE TABLE "finance_demo_session" (
	"token_hash" char(64) PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"household_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"source_hash" char(64) NOT NULL,
	CONSTRAINT "finance_demo_session_actorId_unique" UNIQUE("actor_id"),
	CONSTRAINT "finance_demo_session_householdId_unique" UNIQUE("household_id")
);
--> statement-breakpoint
ALTER TABLE "finance_demo_session" ADD CONSTRAINT "finance_demo_session_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_demo_session" ADD CONSTRAINT "finance_demo_session_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_demo_expiry_idx" ON "finance_demo_session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "finance_demo_source_idx" ON "finance_demo_session" USING btree ("source_hash");