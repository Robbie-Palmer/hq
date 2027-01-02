import { addDays, format, parseISO } from "date-fns";
import { projectHousehold } from "finance-portfolio";
import {
  type InheritanceScenario,
  inheritanceTax,
} from "finance-tax-rules/inheritance-tax";
import { retirementStatementPlan } from "./retirementCapital";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "./retirementProjectionRange";

function dayAfter(date: string) {
  return format(addDays(parseISO(date), 1), "yyyy-MM-dd");
}

function retirementDates(
  input: RetirementStopSearchInput,
  statements: readonly string[],
) {
  const annual = statements.flatMap((date, index) =>
    (index + 1) % 12 === 0 && index < statements.length - 1
      ? [dayAfter(date)]
      : [],
  );
  return [input.facts.startDate, ...annual, input.facts.plannedRetirementDate]
    .filter((date) => date <= input.endDate)
    .toSorted((a, b) => a.localeCompare(b))
    .filter((date, index, dates) => date !== dates[index - 1]);
}

/** Keep the death date fixed while varying only the last working statement. */
export function retirementEstates(input: RetirementStopSearchInput) {
  const scenarios = retirementStopScenarios(input);
  const retired = retirementStatementPlan(scenarios.retired);
  const working = retirementStatementPlan(scenarios.working);
  const dates = retirementDates(
    input,
    working.periods.map(({ date }) => date),
  );
  return dates.map((retirementDate) => {
    const periods = working.periods.map((period, index) =>
      period.date < retirementDate
        ? period
        : (retired.periods[index] ?? period),
    );
    const plan = {
      ...retired,
      annualInflation: input.assumption.annualInflation,
      retirementDate,
      periods,
      work: retired.work.map((job) => ({ ...job, endDate: retirementDate })),
    };
    const rows = projectHousehold(plan);
    const last = rows.at(-1);
    const gap = rows.find((row) => row.shortfall >= 0.005);
    if (!last || gap) return { retirementDate, gap: gap?.date };
    const priceLevel =
      (1 + input.assumption.annualInflation) ** ((rows.length - 1) / 12);
    const openingPounds = (amount: number) => amount / priceLevel;
    let homeEquity = 0;
    let pensionPots = 0;
    for (const account of plan.accounts) {
      const amount = last.balances[account.id] ?? 0;
      if (account.kind === "property" || account.isMortgage)
        homeEquity += amount;
      if (account.kind === "pension") pensionPots += amount;
    }
    return {
      retirementDate,
      estate: {
        openingDate: input.facts.startDate,
        deathDate: input.endDate,
        annualInflation: input.assumption.annualInflation,
        netWealth: openingPounds(last.netWorth),
        homeEquity: openingPounds(homeEquity),
        pensionPots: openingPounds(pensionPots),
      },
    };
  });
}

export function estateOutcomes(
  projections: ReturnType<typeof retirementEstates>,
  scenario: InheritanceScenario,
) {
  return projections.map(({ retirementDate, gap, estate }, time) => ({
    time,
    retirementDate,
    gap,
    estimate: estate ? inheritanceTax({ ...estate, scenario }) : undefined,
  }));
}
