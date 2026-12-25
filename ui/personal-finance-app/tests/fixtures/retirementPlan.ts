import { initialDraft } from "../../components/retirement-stress-planner-model";
import { retirementDefaults } from "../../domain/retirementDefaults";
import type { RetirementPlan } from "../../domain/retirementPlan";

export function householdPlan(): RetirementPlan {
  return {
    ...initialDraft(retirementDefaults("2026-01-01", 32123, [])),
    currency: "GBP",
    pensionAccessOverride: "2048-01-01",
    pensionAccessDate: "2050-01-01",
  };
}
