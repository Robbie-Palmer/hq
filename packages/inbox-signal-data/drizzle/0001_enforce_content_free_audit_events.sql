ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_account_id_mailbox_account_id_fk";
--> statement-breakpoint
DROP INDEX "audit_event_account_hash_uidx";--> statement-breakpoint
DROP INDEX "audit_event_account_occurred_idx";--> statement-breakpoint
ALTER TABLE "audit_event" ALTER COLUMN "account_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_event_hash_uidx" ON "audit_event" USING btree ("event_hash");--> statement-breakpoint
CREATE INDEX "audit_event_occurred_idx" ON "audit_event" USING btree ("occurred_at","id");--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_content_free_check" CHECK ("audit_event"."account_id" IS NULL AND "audit_event"."actor_id" IS NULL
        AND "audit_event"."event_type" IN ('started','completed','failed','blocked')
        AND "audit_event"."actor_type" IN ('system','operator')
        AND "audit_event"."subject_type" IN ('rehearsal','ingestion','archive_purge','mailbox_cleanup','key_rotation')
        AND "audit_event"."subject_id" = "audit_event"."id"::text
        AND "audit_event"."payload" = '{}'::jsonb
        AND "audit_event"."previous_event_hash" IS NULL
        AND "audit_event"."event_hash" = encode(sha256(convert_to("audit_event"."id"::text, 'UTF8')), 'hex'));
--> statement-breakpoint
CREATE TRIGGER audit_event_reject_truncate
  BEFORE TRUNCATE ON "audit_event"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_event_mutation();
