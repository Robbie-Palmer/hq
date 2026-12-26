"use client";

import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { type ReactNode, useMemo, useState } from "react";
import {
  type PropertyPeriod,
  propertyPeriods,
} from "../domain/propertyForecast";
import { ukProperty } from "../domain/recordedProperties";
import { useAssetTracker } from "./asset-tracker-provider";
import { useSavedRetirementScenarioInput } from "./retirement-stress-planner";
import {
  availablePensions,
  compareHousehold,
  fresh,
  type ScenarioInput,
  type ScenarioTracker,
  scenarioFields,
} from "./scenario-plan";
import { selection } from "./tradeoff-fields";

function scopeMemberId(tracker: ScenarioTracker) {
  const scope = tracker.household.activeScope;
  return scope.kind === "member" ? scope.memberId : undefined;
}

function recordedScenario(tracker: ScenarioTracker, input: ScenarioInput) {
  const scenario = fresh(input, tracker);
  const planned = new Set(
    input.facts.contributionPlans?.map((plan) => plan.accountId),
  );
  return {
    ...scenario,
    members: scenario.members.map((member) => {
      if (!member.monthlyPension || member.pensionAccountId) return member;
      const pensions = availablePensions(input, tracker, member.memberId);
      const destination =
        pensions.find((pension) => planned.has(pension.id)) ?? pensions[0];
      return destination
        ? { ...member, pensionAccountId: destination.id }
        : { ...member, monthlyPension: 0 };
    }),
  };
}

function forecast(
  tracker: ScenarioTracker,
  input: ScenarioInput,
  scenario?: HouseholdScenario,
) {
  try {
    const timeline = scenario
      ? { ...scenario, endDate: input.endDate }
      : recordedScenario(tracker, input);
    const comparison = compareHousehold(input, tracker, timeline);
    if (!comparison.result)
      return { error: comparison.error ?? "Check the plan in Decisions." };
    return {
      periods: propertyPeriods(comparison.result.plan, comparison.result.rows),
    };
  } catch (cause) {
    return {
      error:
        cause instanceof Error ? cause.message : "Check the plan in Decisions.",
    };
  }
}

function propertyChoices(tracker: ScenarioTracker) {
  if (
    tracker.baseCurrency !== "GBP" ||
    !tracker.household ||
    !tracker.accountDetails.length
  )
    return [];
  const letting = tracker.accountDetails.some(
    (account) =>
      account.isOpen &&
      account.propertyProfile &&
      ukProperty(account.propertyProfile.country) &&
      account.propertyProfile.history.some(
        (history) => history.use === "rental",
      ),
  );
  const plans = tracker.householdScenarios.filter(
    (scenario) =>
      scenario.scopeMemberId === scopeMemberId(tracker) &&
      scenario.currency === "GBP" &&
      (letting ||
        scenario.propertyChanges?.length ||
        scenario.events?.some((event) => event.kind === "move")),
  );
  return [
    ...(letting
      ? [{ id: "recorded", name: "Recorded properties", scenario: undefined }]
      : []),
    ...plans.map((scenario) => ({
      id: `plan-${scenario.id}`,
      name: scenario.name,
      scenario,
    })),
  ];
}

type ViewProps = Readonly<{
  regular?: ReactNode;
  children: (periods: PropertyPeriod[]) => ReactNode;
}>;

export function PropertyForecast({ regular, children }: ViewProps) {
  const tracker = useAssetTracker(scenarioFields);
  const choices = propertyChoices(tracker);
  const [id, setId] = useState("");
  const selected =
    choices.find((choice) => choice.id === id) ??
    (regular ? undefined : choices[0]);
  const savedPlan = useSavedRetirementScenarioInput(!!selected);
  const enabled = !!selected && !!savedPlan.input;
  const result = useMemo(
    () =>
      enabled && savedPlan.input
        ? forecast(tracker, savedPlan.input, selected?.scenario)
        : undefined,
    [tracker, savedPlan.input, selected, enabled],
  );
  if (!choices.length) return regular ?? null;
  return (
    <PropertyForecastView
      choices={choices}
      selected={selected}
      regular={regular}
      result={
        result ?? (savedPlan.error ? { error: savedPlan.error } : undefined)
      }
      setId={setId}
    >
      {children}
    </PropertyForecastView>
  );
}

function PropertyForecastView({
  choices,
  selected,
  regular,
  result,
  setId,
  children,
}: ViewProps &
  Readonly<{
    choices: ReturnType<typeof propertyChoices>;
    selected: ReturnType<typeof propertyChoices>[number] | undefined;
    result?: { periods?: PropertyPeriod[]; error?: string | null };
    setId: (id: string) => void;
  }>) {
  return (
    <section className="min-w-0 space-y-3">
      {!regular && (
        <h2 className="text-lg font-semibold">Property tax forecast</h2>
      )}
      <label className="grid max-w-sm gap-1 text-xs font-medium">
        <span>{regular ? "Cash flow view" : "Property scenario"}</span>
        <select
          className={selection}
          value={selected?.id ?? ""}
          onChange={(event) => setId(event.target.value)}
        >
          {regular && <option value="">Regular cash flows</option>}
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </select>
      </label>
      {selected ? (
        <div key={selected.id}>
          {result?.periods?.length ? (
            children(result.periods)
          ) : (
            <output className="block text-sm text-muted-foreground">
              {result?.error ?? "No letting or sale in this forecast."}
            </output>
          )}
        </div>
      ) : (
        regular
      )}
    </section>
  );
}
