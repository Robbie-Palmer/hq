import {
  forecastMonths,
  type HouseholdPlan,
  withRental,
} from "finance-portfolio";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import type { JobMoveScenario } from "./jobMoveScenario";
import { applyPropertyChanges } from "./propertyScenario";
import { applyTimeline } from "./scenarioTimeline";
import { linkedJobs } from "./timelineJobs";

export function householdWorkPlan(
  initial: HouseholdPlan,
  scenario: HouseholdScenario,
  jobs: readonly JobMoveScenario[] = [],
  moveMortgages: Readonly<Record<string, readonly string[]>> = {},
): HouseholdPlan {
  const base = applyPropertyChanges(initial, scenario);
  const { members } = scenario;
  const dates = base.periods?.map((p) => p.date) ?? forecastMonths(base);
  const later = members.flatMap((m) =>
    m.laterIncomeDate && m.monthlyLaterIncome
      ? dates
          .filter(
            (date) => date.slice(0, 7) >= (m.laterIncomeDate ?? "").slice(0, 7),
          )
          .map((date) => ({
            date,
            amount: m.monthlyLaterIncome,
            label: "Later income",
          }))
      : [],
  );

  const plan = applyTimeline(
    {
      ...base,
      retirementDate: members.reduce(
        (date, m) => (date > m.stopDate ? date : m.stopDate),
        base.startDate,
      ),
      statePension: undefined,
      statePensions: base.statePensions?.filter((p) =>
        members.some((m) => m.memberId === p.memberId && !m.monthlyLaterIncome),
      ),
      work: members.map((m) => ({
        memberId: m.memberId,
        startDate: base.startDate,
        endDate: m.stopDate,
        annualNetPay: m.monthlyTakeHome * 12,
        annualPension: m.monthlyPension * 12,
        pensionAccountId: m.pensionAccountId,
      })),
      flows: [...base.flows, ...later],
    },
    scenario,
    linkedJobs(scenario, jobs),
    moveMortgages,
  );
  return scenario.rental ? withRental(plan, scenario.rental) : plan;
}
