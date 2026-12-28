CREATE TYPE "public"."household_relationship_kind" AS ENUM('cohabiting', 'married', 'civil-partnership');--> statement-breakpoint
CREATE TABLE "household_relationship" (
	"household_id" uuid NOT NULL,
	"first_entity_id" uuid NOT NULL,
	"second_entity_id" uuid NOT NULL,
	"kind" "household_relationship_kind" NOT NULL,
	CONSTRAINT "household_relationship_pk" PRIMARY KEY("household_id","first_entity_id","second_entity_id"),
	CONSTRAINT "household_relationship_ordered_pair_check" CHECK ("household_relationship"."first_entity_id" < "household_relationship"."second_entity_id")
);
--> statement-breakpoint
ALTER TABLE "household_relationship" ADD CONSTRAINT "household_relationship_first_person_fk" FOREIGN KEY ("household_id","first_entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_relationship" ADD CONSTRAINT "household_relationship_second_person_fk" FOREIGN KEY ("household_id","second_entity_id") REFERENCES "public"."financial_entity"("household_id","id") ON DELETE cascade ON UPDATE no action;