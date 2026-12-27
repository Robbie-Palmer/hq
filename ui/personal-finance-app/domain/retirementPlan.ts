import { RetirementStressDraftSchema } from "personal-finance-contracts/planner-drafts";
import { z } from "zod";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";
import { CurrencySchema } from "./currency";

// A new browser plan has no legacy pension date. Never invent one for a backup.
export const RetirementPlanSchema = RetirementStressDraftSchema.extend({
  continueEstimatedPayroll: z.boolean().optional(),
  currency: CurrencySchema,
  pensionAccessDate:
    RetirementStressDraftSchema.shape.pensionAccessDate.optional(),
});

export type RetirementPlan = z.infer<typeof RetirementPlanSchema>;
export type RetirementPlanEdit = {
  localDatasetId: string | undefined;
  previous: RetirementPlan | undefined;
  plan: RetirementPlan;
};

export function validRetirementProperty(data: AssetTrackerData) {
  const plan = data.retirementDraft;
  if (!plan?.housingPropertyId)
    return plan?.housingStrategy !== "release-equity";
  return data.accounts.some(
    (account) =>
      account.id === plan.housingPropertyId &&
      account.assetType === "property" &&
      account.currency === plan.currency,
  );
}

export function saveRetirementPlan(
  data: AssetTrackerData,
  edit: RetirementPlanEdit,
) {
  if (
    data.household.activeScope.kind !== "household" ||
    data.localDatasetId !== edit.localDatasetId ||
    data.settings.baseCurrency !== edit.plan.currency ||
    JSON.stringify(data.retirementDraft) !== JSON.stringify(edit.previous)
  ) {
    throw new AssetTrackerDataError(
      "The household or saved plan changed. Reload before saving your retirement plan.",
    );
  }
  const updated = { ...data, retirementDraft: edit.plan };
  if (!validRetirementProperty(updated))
    throw new AssetTrackerDataError(
      "Choose a property in the plan currency or select Retain home.",
    );
  return updated;
}
