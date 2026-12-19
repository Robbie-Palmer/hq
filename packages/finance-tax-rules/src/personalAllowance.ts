import type { ruleDataset } from "./data";

// ITA 2007 s35(3) rounds the remaining allowance UP to whole pounds.
// With a whole-pound allowance this means counting only complete £2 steps.
export function personalAllowance(
  adjustedNetIncomePence: number,
  rule: (typeof ruleDataset.incomeTax)[number],
): number {
  const excess = Math.max(
    0,
    adjustedNetIncomePence -
      rule.personalAllowanceTaper.adjustedNetIncomeStartsAtPence,
  );
  const reduction =
    Math.floor(
      excess / rule.personalAllowanceTaper.perExcessIncomePence,
    ) * rule.personalAllowanceTaper.allowanceReductionPence;
  return Math.max(0, rule.standardPersonalAllowancePence - reduction);
}
