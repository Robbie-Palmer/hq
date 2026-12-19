ALTER TABLE "household_relationship" ADD COLUMN "planned_kind" "household_relationship_kind";--> statement-breakpoint
ALTER TABLE "household_relationship" ADD COLUMN "planned_for" text;--> statement-breakpoint
ALTER TABLE "household_relationship" ADD CONSTRAINT "household_relationship_plan_check" CHECK ((
    ("household_relationship"."planned_kind" is null and "household_relationship"."planned_for" is null)
    or ("household_relationship"."planned_kind" is not null and "household_relationship"."planned_for" is not null
      and "household_relationship"."planned_kind" <> "household_relationship"."kind"
      and "household_relationship"."planned_for" ~ '^[0-9]{4}-(0[1-9]|1[0-2])(-[0-9]{2})?$')
  ));