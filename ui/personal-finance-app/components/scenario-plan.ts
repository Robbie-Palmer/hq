import {
  type HouseholdScenario,
  HouseholdScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import {
  forecastCashFlowAccountId,
  futureCashFlowForecastItems,
} from "../domain/futureCashFlow";
import { applyScenarioSavings } from "../domain/householdOptimiser";
import { householdWorkPlan } from "../domain/householdScenario";
import {
  linkedPropertyMortgages,
  linkProperties,
} from "../domain/propertyScenario";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "../domain/retirementProjectionRange";
import { retirementRiskPlan } from "../domain/retirementRisk";
import { scenarioProjection } from "../domain/scenarioComparison";
import { scenarioTaxes } from "../domain/scenarioTaxes";
import { planningMembers } from "../domain/statePension";
import { linkedJobs } from "../domain/timelineJobs";
import { todayIsoDate } from "../lib";
import { allocationOptions, reserveAccounts } from "./allocation-options";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

export const scenarioFields = selectAssetTrackerFields(
  "baseCurrency",
  "household",
  "householdAccounts",
  "householdScenarios",
  "saveHouseholdScenario",
  "jobMoveScenarios",
  "employmentPayReferences",
  "futureCashFlows",
  "localDatasetId",
  "taxPosition",
  "taxEstimate",
  "accountDetails",
  "emergencyFundAnalysis",
  "pensionEvidence",
);
export type ScenarioTracker = ReturnType<typeof scenarioFields>;
export type ScenarioInput = RetirementStopSearchInput;
export function availablePensions(
  input: ScenarioInput,
  t: ScenarioTracker,
  id: string,
) {
  const owned = new Set(
    t.householdAccounts
      .filter(
        (a) => a.ownership.kind === "personal" && a.ownership.memberId === id,
      )
      .map((a) => a.id),
  );
  return input.facts.accounts.filter(
    (a) => a.taxWrapper === "pension" && owned.has(a.id),
  );
}
export function fresh(
  input: ScenarioInput,
  t: ScenarioTracker,
  id: string = crypto.randomUUID(),
): HouseholdScenario {
  const { facts, endDate } = input;
  const scope = t.household.activeScope;
  const planned = facts.plannedRetirementDate;
  const stopDate = planned > endDate ? endDate : planned;
  const monthly = (n: number) => Math.round((n * 100) / 12) / 100;
  const members = planningMembers(t.household).map(({ id }) => {
    const pay = t.employmentPayReferences.find((p) => p.id === id);
    const pensions = availablePensions(input, t, id);
    const workplace = pensions.filter((a) =>
      facts.contributionPlans?.some((c) => c.accountId === a.id),
    );
    const options = workplace.length === 1 ? workplace : pensions;
    return {
      memberId: id,
      stopDate,
      monthlyTakeHome: monthly(pay?.annualTakeHome ?? 0),
      monthlyPension: monthly(
        (pay?.annualEmployeePension ?? 0) + (pay?.annualEmployerPension ?? 0),
      ),
      pensionAccountId: options.length === 1 ? options[0]?.id : undefined,
      monthlyLaterIncome: 0,
    };
  });
  return {
    id,
    name: "Household timeline",
    currency: "GBP",
    scopeMemberId: scope.kind === "member" ? scope.memberId : undefined,
    endDate,
    annualSpending: facts.annualSpending,
    members,
  };
}

function linkedCosts(
  s: HouseholdScenario,
  t: ScenarioTracker,
  input: ScenarioInput,
) {
  const ids = new Set(
    linkedJobs(s, t.jobMoveScenarios).flatMap(
      (j) => j.includedFutureCashFlowIds ?? [],
    ),
  );
  const records = t.futureCashFlows.filter((f) => ids.has(f.id));
  if (
    records.length !== ids.size ||
    records.some((f) => f.currency !== s.currency)
  )
    throw new Error(
      "Review the payments linked to this job and their currency.",
    );
  const items = futureCashFlowForecastItems(records, {
    decisionIds: [...ids],
    amount: "expected",
    timing: "expected",
  });
  return items
    .filter((item) => item.date > input.facts.startDate)
    .map((item) => ({
      date: item.date,
      label: item.name,
      accountId: forecastCashFlowAccountId(item),
      amount: item.direction === "receipt" ? item.amount : -item.amount,
    }));
}

function trial(input: ScenarioInput, t: ScenarioTracker, s: HouseholdScenario) {
  for (const person of s.members) {
    const accounts = availablePensions(input, t, person.memberId);
    if (
      [person.pensionAccountId, person.sipp?.accountId].some(
        (id) => id && !accounts.some((a) => a.id === id),
      )
    )
      throw new Error(
        "Choose a pension owned by this person with an opening balance.",
      );
  }
  const { retired } = retirementStopScenarios({
    ...input,
    facts: {
      ...input.facts,
      annualSpending: s.annualSpending,
      plannedFlows: [
        ...(input.facts.plannedFlows ?? []),
        ...linkedCosts(s, t, input),
      ],
    },
  });
  const base = retirementRiskPlan(retired, input.assumption, retired.startDate);
  const linked = linkProperties(t, base, s);
  const moveMortgages = Object.fromEntries(
    (s.events ?? []).flatMap((event) =>
      event.kind === "move" && !event.retain
        ? [
            [
              event.propertyId,
              linkedPropertyMortgages(t, linked, event.propertyId),
            ],
          ]
        : [],
    ),
  );
  const plan = householdWorkPlan(
    {
      ...linked,
      shortfallBorrowingRate: 0.07,
    },
    s,
    t.jobMoveScenarios,
    moveMortgages,
  );
  if (!s.savings) return { ...scenarioProjection(plan), base: plan };
  const today = planningStart(plan.startDate);
  const { choices } = allocationOptions(plan, t, undefined, today);
  const projection = scenarioProjection(
    applyScenarioSavings(
      {
        plan,
        choices,
        members: s.members,
        today,
        cashIds: reserveAccounts(plan, t).map((a) => a.id),
      },
      s.savings,
    ),
  );
  return { ...projection, base: plan };
}

export function projectRentAlternative(
  input: ScenarioInput,
  tracker: ScenarioTracker,
  scenario: HouseholdScenario,
  moveId: string,
) {
  return trial(input, tracker, {
    ...scenario,
    events: scenario.events?.map((event) =>
      event.id === moveId && event.kind === "move"
        ? { ...event, replacementPrice: 0 }
        : event,
    ),
  });
}

export function planningStart(start: string) {
  const today = todayIsoDate();
  return today > start ? today : start;
}

function checkTimeline(
  input: ScenarioInput,
  t: ScenarioTracker,
  s: HouseholdScenario,
) {
  const members = planningMembers(t.household);
  if (
    s.currency !== "GBP" ||
    s.endDate !== input.endDate ||
    members.length !== s.members.length ||
    !members.every((m) => s.members.some((p) => p.memberId === m.id))
  )
    throw new Error(
      `Use a timeline with the same people, currency and forecast end date. Open “${s.name}” to update it or choose another comparison.`,
    );
}

function referenceTimeline(s: HouseholdScenario, t: ScenarioTracker) {
  if (!s.compareId)
    return {
      ...s,
      events: undefined,
      savings: undefined,
      propertyChanges: undefined,
    };
  const saved = t.householdScenarios.find((p) => p.id === s.compareId);
  if (!saved || saved.id === s.id || saved.scopeMemberId !== s.scopeMemberId)
    throw new Error("Select another saved timeline in this view.");
  return saved;
}

// Saved dates can pass as balances move forward. Keep new or rescheduled
// events out of months already covered by those balances.
function checkEventDates(
  start: string,
  draft: HouseholdScenario,
  source?: HouseholdScenario,
) {
  for (const event of draft.events ?? []) {
    if (event.date.slice(0, 7) > start.slice(0, 7)) continue;
    const saved = source?.events?.find((e) => e.id === event.id);
    if (
      saved?.date !== event.date ||
      saved.kind !== event.kind ||
      ("memberId" in event &&
        (!("memberId" in saved) || saved.memberId !== event.memberId))
    )
      throw new Error(
        `${event.label} · Choose a month after the opening balances.`,
      );
  }
}

type PropertyChange = NonNullable<HouseholdScenario["propertyChanges"]>[number];
function samePropertyChange(a: PropertyChange, b: PropertyChange) {
  return (
    a.propertyId === b.propertyId &&
    a.date === b.date &&
    a.use === b.use &&
    a.rent === b.rent &&
    a.vacancy === b.vacancy &&
    a.management === b.management &&
    a.repairs === b.repairs &&
    a.insurance === b.insurance &&
    a.saleFees === b.saleFees
  );
}

function checkPropertyChangeDates(
  start: string,
  draft: HouseholdScenario,
  source?: HouseholdScenario,
) {
  for (const change of draft.propertyChanges ?? []) {
    if (change.date.slice(0, 7) > start.slice(0, 7)) continue;
    if (
      !source?.propertyChanges?.some((saved) =>
        samePropertyChange(saved, change),
      )
    )
      throw new Error(
        "Property change · Choose a month after the opening balances.",
      );
  }
}

// Apply today's balances and forecast assumptions to both timelines.
export function compareHousehold(
  input: ScenarioInput,
  t: ScenarioTracker,
  draft: HouseholdScenario,
  source = t.householdScenarios.find((saved) => saved.id === draft.id),
) {
  if (draft.annualSpending < 0.01)
    return { error: "Enter annual spending of at least £0.01." };
  if (draft.savings?.targets.some((t) => !t.accountId || !t.amount || !t.start))
    return {
      error:
        "Choose a destination, monthly amount and start month for each payment.",
    };
  const parsed = HouseholdScenarioSchema.safeParse(draft);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the scenario." };
  const s = parsed.data;
  try {
    const reference = referenceTimeline(s, t);
    checkTimeline(input, t, s);
    checkEventDates(input.facts.startDate, s, source);
    checkPropertyChangeDates(input.facts.startDate, s, source);
    if (s.compareId) checkTimeline(input, t, reference);
    const result = trial(input, t, s);
    const today = todayIsoDate();
    const taxes = (projection: typeof result, timeline: HouseholdScenario) =>
      scenarioTaxes(
        projection,
        timeline,
        t.jobMoveScenarios,
        t.employmentPayReferences,
        today,
      );
    const tax = taxes(result, s);
    try {
      const baseline = trial(input, t, reference);
      const defaultName = s.savings
        ? "No events or monthly split"
        : "No events";
      return {
        baseline,
        result,
        tax,
        referenceTax: taxes(baseline, reference),
        household: t.household,
        title: s.name,
        comparedTo: s.compareId ? reference.name : defaultName,
      };
    } catch (cause) {
      if (!s.compareId) throw cause;
      const reason =
        cause instanceof Error ? cause.message : "Check the saved timeline.";
      return {
        result,
        tax,
        referenceError: `Cannot compare with “${reference.name}”. ${reason} You can still save this timeline.`,
      };
    }
  } catch (cause) {
    return {
      error: cause instanceof Error ? cause.message : "Check the timeline.",
    };
  }
}
