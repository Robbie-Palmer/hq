ALTER TABLE "fund_weight" DROP CONSTRAINT "fund_weight_fraction";--> statement-breakpoint
ALTER TABLE "future_cash_flow_stage" DROP CONSTRAINT "future_cash_flow_stage_amount_check";--> statement-breakpoint
ALTER TABLE "fund_weight" ADD CONSTRAINT "fund_weight_fraction" CHECK ("fund_weight"."weight" >= 0 and "fund_weight"."weight" <= 1);--> statement-breakpoint
ALTER TABLE "future_cash_flow_stage" ADD CONSTRAINT "future_cash_flow_stage_amount_check" CHECK (
    "future_cash_flow_stage"."expected_amount" > 0 and
    (("future_cash_flow_stage"."minimum_amount" is null and "future_cash_flow_stage"."maximum_amount" is null) or
    ("future_cash_flow_stage"."minimum_amount" is not null and "future_cash_flow_stage"."maximum_amount" is not null
      and "future_cash_flow_stage"."minimum_amount" >= 0 and "future_cash_flow_stage"."minimum_amount" <= "future_cash_flow_stage"."expected_amount"
      and "future_cash_flow_stage"."maximum_amount" >= "future_cash_flow_stage"."expected_amount"))
  );