import { sumAmounts } from "finance-money";
import type { HouseholdPlan } from "finance-portfolio";
import { checkpoint, type Progress } from "./comparisonProgress";
import {
  book,
  cashEvents,
  gaps,
  incidentMonths,
  options,
  overlay,
  type Study,
  supportCases,
} from "./insuranceOptions";
import { delay } from "./insuranceRisk";
import { scenarioProjection } from "./scenarioComparison";

function outcome(plan: HouseholdPlan, stop: string) {
  const { rows, summary } = scenarioProjection(plan);
  const retirement = rows.find((r) => r.date.slice(0, 7) === stop.slice(0, 7));
  if (!retirement)
    throw new Error("Choose a retirement month within the projection.");
  if (rows.some((r) => r.ledger.unpostedIncome >= 0.005))
    throw new Error(
      "Choose an accessible account for surplus income before comparing protection.",
    );
  return {
    ...summary,
    skippedTransfer: rows.find((r) => r.unallocated >= 0.005)?.date,
    atRetirement: retirement.netWorth,
    path: rows.map((r) => ({
      date: r.date,
      accessible: sumAmounts(r.accessible, -(r.shortfallDebt ?? 0)),
      netWorth: r.netWorth,
    })),
  };
}

export type SelectedResult = Pick<
  Awaited<ReturnType<typeof compareQuotes>>,
  "base" | "stop" | "end" | "without"
> &
  Pick<
    Awaited<ReturnType<typeof compareQuotes>>["comparisons"][number],
    "withCover" | "excluded" | "noIncident"
  >;

export async function compareQuotes(
  input: Study,
  signal: AbortSignal,
  progress: Progress,
) {
  const { plan, policy } = input;
  const cases = supportCases(input);
  const { terms } = cases.find((c) => c.esa === policy.sickness?.esa)!;
  const choices = options(policy);
  const stop = plan.retirementDate;
  const step = checkpoint(signal, progress);
  const base = outcome(plan, stop);
  const branches = [];
  const selected = [];
  for (const [k, branch] of cases.entries()) {
    const rows = [];
    for (const [i, choice] of choices.entries()) {
      await step(k * choices.length + i, (cases.length + 1) * choices.length);
      const events = cashEvents(branch.terms, choice.indices, true).events;
      const result = outcome(overlay(plan, events), stop);
      rows.push({
        label: choice.label,
        peakDebt: result.peakDebt,
        shortfall: result.shortfall,
      });
      if (branch.terms === terms) selected.push(result);
    }
    branches.push({
      esa: branch.esa,
      net: branch.terms[0]?.sickness?.net,
      rows,
    });
  }
  const without = selected[0]!;
  const comparisons = [];
  for (const [i, choice] of choices.slice(1).entries()) {
    await step(
      cases.length * choices.length + i,
      (cases.length + 1) * choices.length,
    );
    const withCover = selected[i + 1]!;
    const excluded = outcome(
      overlay(
        plan,
        cashEvents(
          terms,
          choice.indices,
          true,
          terms.map(() => true),
        ).events,
      ),
      stop,
    );
    const noIncident = outcome(
      overlay(plan, cashEvents(terms, choice.indices, false).events),
      stop,
    );
    comparisons.push({
      ...choice,
      withCover,
      excluded,
      noIncident,
      benefits: sumAmounts(...choice.indices.map((j) => terms[j]!.benefits)),
      premiums: sumAmounts(
        ...choice.indices.map((j) => terms[j]!.fullPremiums),
      ),
    });
  }
  return {
    base,
    without,
    comparisons,
    stop,
    end: plan.endDate,
    branches: cases.length > 1 ? branches : undefined,
  };
}

export async function sensitivities(
  input: Study,
  signal: AbortSignal,
  progress: Progress,
) {
  const { policy, plan } = input;
  const dates = incidentMonths(input);
  const choices = options(policy).filter((o) => o.indices.length <= 1);
  const timings = dates.filter(
    (_, i) => i % Math.ceil(dates.length / 12) === 0 || i === dates.length - 1,
  );
  const durations =
    policy.type === "Life"
      ? []
      : [
          ...new Set(
            [1, 3, 6, 12, 24, 36, 60, 120, policy.absent].filter((n) => n > 0),
          ),
        ].sort((a, b) => a - b);
  const step = checkpoint(signal, progress);
  const baseline = gaps(plan);
  let index = 0;
  async function sample(date: string, months: number) {
    await step(index++, timings.length + durations.length);
    const terms = book(input, date, months, true);
    return choices.map(({ indices }) => {
      const path = overlay(plan, cashEvents(terms, indices, true).events);
      const result = gaps(path);
      return {
        loss: baseline.worth - result.worth,
        gap: result.gap,
        delay: result.gap >= 0.005 ? delay(path) : 0,
      };
    });
  }
  const byDate = [],
    byDuration = [];
  for (const date of timings)
    byDate.push({ date, values: await sample(date, policy.absent) });
  for (const months of durations)
    byDuration.push({ months, values: await sample(policy.incident, months) });
  return { byDate, byDuration, choices };
}
