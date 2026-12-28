import {
  type FundScenario,
  FundScenarioSchema,
  fundLinkIssue,
} from "personal-finance-contracts/planner-drafts";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";

export type FundScenarioEdit = {
  localDatasetId?: string;
  memberId: string;
  previous: FundScenario[];
  scenarios: FundScenario[];
};

export function saveFundScenarios(
  data: AssetTrackerData,
  edit: FundScenarioEdit,
) {
  const previous = edit.previous.map((scenario) =>
    FundScenarioSchema.parse(scenario),
  );
  const scenarios = edit.scenarios.map((scenario) =>
    FundScenarioSchema.parse(scenario),
  );
  const all = data.fundScenarios ?? [];
  const current = all.filter((scenario) => scenario.memberId === edit.memberId);
  const scope = data.household.activeScope;
  const members = new Set(data.household.members.map((member) => member.id));
  const issue = fundLinkIssue(scenarios);
  if (
    data.localDatasetId !== edit.localDatasetId ||
    data.settings.baseCurrency !== "GBP" ||
    !members.has(edit.memberId) ||
    (scope.kind === "member" && scope.memberId !== edit.memberId) ||
    JSON.stringify(current) !== JSON.stringify(previous) ||
    previous.some((scenario) => scenario.memberId !== edit.memberId) ||
    scenarios.some(
      (scenario) =>
        scenario.memberId !== edit.memberId ||
        !members.has(scenario.memberId) ||
        (scope.kind === "member" && scope.memberId !== scenario.memberId),
    ) ||
    issue
  ) {
    throw new AssetTrackerDataError(
      issue ??
        "The household or taxable fund comparisons changed. Reload before saving.",
    );
  }
  const next = [
    ...all.filter((scenario) => scenario.memberId !== edit.memberId),
    ...scenarios,
  ];
  return { ...data, fundScenarios: next.length ? next : undefined };
}
