import {
  type HouseholdScenario,
  HouseholdScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";
import { linkedJobs } from "./timelineJobs";

export type HouseholdScenarioEdit = {
  localDatasetId: string | undefined;
  previous?: HouseholdScenario;
  scenario?: HouseholdScenario;
};

function removeComparison(scenario: HouseholdScenario, id: string) {
  if (scenario.compareId !== id) return scenario;
  const { compareId: _removed, ...unlinked } = scenario;
  return unlinked;
}

// Compare just the edited record under the workspace lock. A concurrent edit to
// another scenario should survive without forcing a reload.
export function saveHouseholdScenario(
  data: AssetTrackerData,
  edit: HouseholdScenarioEdit,
) {
  const previous =
    edit.previous && HouseholdScenarioSchema.parse(edit.previous);
  const next = edit.scenario && HouseholdScenarioSchema.parse(edit.scenario);
  const id = previous?.id ?? next?.id;
  const all = data.householdScenarios ?? [];
  const current = all.find((s) => s.id === id);
  const scope = data.household.activeScope;
  const memberId = scope.kind === "member" ? scope.memberId : undefined;
  if (
    !id ||
    data.localDatasetId !== edit.localDatasetId ||
    data.settings.baseCurrency !== "GBP" ||
    (current && current.scopeMemberId !== memberId) ||
    (next &&
      (next.id !== id ||
        next.scopeMemberId !== memberId ||
        next.currency !== "GBP")) ||
    JSON.stringify(current) !== JSON.stringify(previous)
  ) {
    throw new AssetTrackerDataError(
      "The household or saved timeline changed. Reload before saving.",
    );
  }
  const others = all.filter((s) => s.id !== id);
  if (!next)
    return {
      ...data,
      householdScenarios: others.map((s) => removeComparison(s, id)),
    };
  if (!memberId && next.members.length !== data.household.members.length)
    throw new AssetTrackerDataError(
      "The household members changed. Reload before saving.",
    );
  validateLinks(data, next, others);
  return { ...data, householdScenarios: [...others, next] };
}

function validateLinks(
  data: AssetTrackerData,
  next: HouseholdScenario,
  others: HouseholdScenario[],
) {
  if (
    next.compareId &&
    !others.some(
      (s) =>
        s.id === next.compareId &&
        s.scopeMemberId === next.scopeMemberId &&
        s.currency === next.currency,
    )
  )
    throw new AssetTrackerDataError(
      "Choose another timeline in the same view.",
    );
  linkedJobs(next, data.jobMoveScenarios ?? [], data.household.members[0]?.id);
}
