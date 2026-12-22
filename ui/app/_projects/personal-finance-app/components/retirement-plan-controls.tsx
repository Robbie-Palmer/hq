import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AssetTrackerDataError } from "../domain/assetTrackerError";
import {
  type RetirementPlan,
  RetirementPlanSchema,
} from "../domain/retirementPlan";
import type { AssetTrackerContextValue } from "./asset-tracker-provider";
import {
  editablePlan,
  type RetirementStressDraft,
} from "./retirement-stress-planner-model";

type Tracker = Pick<
  AssetTrackerContextValue,
  | "household"
  | "retirementDraft"
  | "saveRetirementDraft"
  | "localDatasetId"
  | "baseCurrency"
>;

type Controls = Readonly<{
  tracker: Tracker;
  draft: RetirementStressDraft;
  setDraft: (value: RetirementStressDraft) => void;
  earlier: RetirementStressDraft | null;
}>;

function usePlanSave(tracker: Tracker, draft: RetirementStressDraft) {
  const { baseCurrency, retirementDraft: previous, localDatasetId } = tracker;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matching = previous?.currency === baseCurrency ? previous : undefined;
  const candidate = RetirementPlanSchema.safeParse({
    ...draft,
    currency: baseCurrency,
    pensionAccessOverride: draft.pensionAccessOverride || undefined,
    exploration: matching?.exploration,
  });
  const saved =
    matching &&
    candidate.success &&
    JSON.stringify(candidate.data) === JSON.stringify(matching);
  async function save(plan: RetirementPlan) {
    setError(null);
    setSaving(true);
    try {
      await tracker.saveRetirementDraft({
        plan,
        previous,
        localDatasetId,
      });
    } catch (cause) {
      setError(
        cause instanceof AssetTrackerDataError
          ? cause.message
          : "Could not save the plan. Check browser storage and Web Locks support, then try again.",
      );
    } finally {
      setSaving(false);
    }
  }
  const label =
    previous && !matching
      ? `Replace ${previous.currency} plan with ${baseCurrency} plan`
      : "Save household plan";
  return { saved, saving, matching, candidate, save, label, error, setError };
}

function HouseholdPlan({
  tracker,
  draft,
  setDraft,
}: Omit<Controls, "earlier">) {
  const { saved, saving, matching, candidate, save, label, error, setError } =
    usePlanSave(tracker, draft);
  return (
    <>
      <output className="block">
        {saved
          ? "This plan is saved in this browser and will be included in your next backup."
          : "Edits stay in this browser. Save one household plan to include it in future backups."}
      </output>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={saving || saved || !candidate.success}
          onClick={
            candidate.success ? () => void save(candidate.data) : undefined
          }
        >
          {saving ? "Saving…" : label}
        </Button>
        {matching && !saved && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => {
              setError(null);
              setDraft(editablePlan(matching));
            }}
          >
            Revert to saved plan
          </Button>
        )}
      </div>
      {!candidate.success && (
        <p role="alert">
          Check the dates and assumptions before saving this plan.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function RetirementPlanControls({ earlier, ...props }: Controls) {
  return (
    <div className="space-y-2 text-sm">
      {props.tracker.household.activeScope.kind === "household" ? (
        <HouseholdPlan {...props} />
      ) : (
        <p>
          Member edits stay in this browser. Switch to the household view to
          save a plan in backups.
        </p>
      )}
      {earlier && (
        <div className="space-y-1">
          <p>
            Earlier browser edits may belong to a different workspace. Review
            them before saving.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => props.setDraft(earlier)}
          >
            Load earlier browser edits
          </Button>
        </div>
      )}
    </div>
  );
}
