ALTER TYPE "public"."mortgage_schedule_kind" ADD VALUE 'recorded_payment';--> statement-breakpoint
ALTER TABLE "mortgage_schedule_entry" DROP CONSTRAINT "mortgage_schedule_entry_value_check";--> statement-breakpoint
ALTER TABLE "mortgage_schedule_entry" ADD CONSTRAINT "mortgage_schedule_entry_value_check" CHECK ((
    "mortgage_schedule_entry"."kind"::text in ('fee', 'overpayment', 'recorded_payment') and "mortgage_schedule_entry"."amount" is not null
    and "mortgage_schedule_entry"."amount" >= 0 and "mortgage_schedule_entry"."remaining_term_months" is null
  ) or (
    "mortgage_schedule_entry"."kind" = 'term_change' and "mortgage_schedule_entry"."amount" is null
    and "mortgage_schedule_entry"."remaining_term_months" is not null and "mortgage_schedule_entry"."remaining_term_months" > 0
  ));