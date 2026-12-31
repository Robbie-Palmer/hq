import { Button } from "@hq/ui/button";
import { useState } from "react";
import { AssetTrackerDataError } from "../domain/assetTrackerError";
import {
  type RetirementPlan,
  RetirementPlanSchema,
} from "../domain/retirementPlan";
import type { AssetTrackerContextValue } from "./asset-tracker-provider";
import { useWorkspaceMode } from "./demo-session";
import type { useStoredRetirementStressDraft } from "./retirement-stress-planner-model";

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
  editor: ReturnType<typeof useStoredRetirementStressDraft>;
}>;

function usePlanSave({ tracker, editor }: Controls) {
  const { baseCurrency, retirementDraft: latest, localDatasetId } = tracker;
  const { draft, previous } = editor;
  const conflict = JSON.stringify(previous) !== JSON.stringify(latest);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matching = latest?.currency === baseCurrency ? latest : undefined;
  const candidate = RetirementPlanSchema.safeParse({
    ...draft,
    currency: baseCurrency,
    pensionAccessOverride: draft.pensionAccessOverride || undefined,
    exploration: matching?.exploration,
  });
  const saved =
    !conflict &&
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
      editor.saved(plan);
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
    latest && !matching
      ? `Replace ${latest.currency} plan with ${baseCurrency} plan`
      : "Save household plan";
  function revert() {
    setError(null);
    editor.revert();
  }
  return {
    saved,
    saving,
    matching,
    valid: candidate.success,
    onSave:
      candidate.success && !saved && !saving && !conflict
        ? () => void save(candidate.data)
        : undefined,
    label,
    error,
    conflict,
    revert,
  };
}

function PlanSaveStatus({ saved }: Readonly<{ saved: boolean }>) {
  const mode = useWorkspaceMode();
  const message = {
    local:
      "This plan is saved in this browser and will be included in your next backup.",
    demo: "This plan is saved for this demo session.",
    private: "This plan is saved to your household.",
  };
  return (
    <output className="block">
      {saved
        ? message[mode]
        : "Edits stay in this browser. Save one household plan to include it in future backups."}
    </output>
  );
}

function HouseholdPlan(props: Controls) {
  const {
    saved,
    saving,
    matching,
    valid,
    onSave,
    label,
    error,
    conflict,
    revert,
  } = usePlanSave(props);
  return (
    <>
      <PlanSaveStatus saved={Boolean(saved)} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={!onSave} onClick={onSave}>
          {saving ? "Saving…" : label}
        </Button>
        {(conflict || matching) && !saved && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={revert}
          >
            {matching ? "Revert to saved plan" : "Discard outdated edits"}
          </Button>
        )}
      </div>
      {!valid && (
        <p role="alert">
          Check the dates and assumptions before saving this plan.
        </p>
      )}
      {conflict && (
        <p role="alert">
          The saved plan changed since you started editing. Copy any changes you
          want to keep before discarding these edits.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function RetirementPlanControls(props: Controls) {
  const { earlier, setDraft } = props.editor;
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
            onClick={() => setDraft(earlier)}
          >
            Load earlier browser edits
          </Button>
        </div>
      )}
    </div>
  );
}
