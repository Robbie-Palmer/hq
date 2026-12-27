import {
  type SavingScenario,
  SavingScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";

export type SavingEdit = {
  localDatasetId?: string;
  previous?: SavingScenario;
  scenario?: SavingScenario;
};

export function saveSavingScenario(data: AssetTrackerData, edit: SavingEdit) {
  const next = edit.scenario && SavingScenarioSchema.parse(edit.scenario);
  const record = next ?? edit.previous;
  const all = data.savingScenarios ?? [];
  const current = all.find((s) => s.id === record?.id);
  const scope = data.household.activeScope;
  if (
    !record ||
    data.localDatasetId !== edit.localDatasetId ||
    data.settings.baseCurrency !== "GBP" ||
    (scope.kind === "member" && scope.memberId !== record.memberId) ||
    (current && current.memberId !== record.memberId) ||
    JSON.stringify(current) !==
      JSON.stringify(edit.previous && SavingScenarioSchema.parse(edit.previous))
  ) {
    throw new AssetTrackerDataError(
      "The household or saving scenario changed. Reload before saving.",
    );
  }
  const others = all.filter((s) => s.id !== record.id);
  return { ...data, savingScenarios: next ? [...others, next] : others };
}
