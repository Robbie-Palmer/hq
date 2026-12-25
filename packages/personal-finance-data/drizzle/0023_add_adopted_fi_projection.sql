ALTER TABLE "financial_decision_plan" ADD COLUMN "fi_target" numeric;--> statement-breakpoint
ALTER TABLE "financial_decision_plan" ADD COLUMN "fi_through" date;--> statement-breakpoint
ALTER TABLE "financial_decision_plan" ADD COLUMN "fi_expected_date" date;--> statement-breakpoint
ALTER TABLE "financial_decision_plan" ADD CONSTRAINT "adopted_fi_projection_check" CHECK ((
        "financial_decision_plan"."fi_through" is null and "financial_decision_plan"."fi_target" is null and "financial_decision_plan"."fi_expected_date" is null
      ) or (
        "financial_decision_plan"."kind" = 'adopted-forecast' and "financial_decision_plan"."fi_through" is not null
        and ("financial_decision_plan"."fi_target" is null or "financial_decision_plan"."fi_target" > 0)
        and ("financial_decision_plan"."fi_expected_date" is null or (
          "financial_decision_plan"."fi_target" is not null and "financial_decision_plan"."fi_expected_date" <= "financial_decision_plan"."fi_through"
        ))
      ));