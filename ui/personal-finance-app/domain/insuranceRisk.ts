import {
  extendFinalRoles,
  type HouseholdPlan,
  householdFundingTest,
  incidentDistribution,
  recoveryMonths,
  ukDeathProbability,
} from "finance-portfolio";
import type {
  RiskMix,
  TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import {
  book,
  cashEvents,
  gaps,
  incidentMonths,
  options,
  overlay,
  quotes,
  type Study,
} from "./insuranceOptions";
import { commonMarketPaths } from "./pairedRisk";
import { ageInMonth } from "./profileAge";
import { statementPayroll } from "./scenarioComparison";
import { monthAt, monthDistance } from "./workSpending";

export function eventDistribution(input: Study, dates = incidentMonths(input)) {
  const { policy: p, birth } = input;
  return incidentDistribution(
    dates.map((d) => {
      if (p.type === "Life" && p.mortality) {
        const age = ageInMonth(birth, d);
        if (age == null)
          throw new Error(
            "Set a birth month in Settings or choose a manual rate.",
          );
        return ukDeathProbability(p.mortality, age);
      }
      if (p.incidence == null)
        throw new Error(
          "Enter an annual incident assumption or choose an ONS table for life cover.",
        );
      return p.incidence / 100;
    }),
  );
}
function presentValue(events: TimelineEvent[], start: string, rate: number) {
  let result = 0;
  for (const e of events)
    if (e.kind === "receipt" || e.kind === "cost") {
      const first = monthDistance(start, e.date);
      const n = monthDistance(e.date, e.through ?? e.date) + 1;
      for (let i = 0; i < n; i++)
        result += e.amount / (1 + rate / 100) ** ((first + i) / 12);
    }
  return result;
}
function randomDraw() {
  let state = 970241;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
// Only people still in work at the planned stop can extend their final role.
// No return to work is assumed after a permanent absence or death.
export function delay(plan: HouseholdPlan) {
  const prepared = statementPayroll(plan, true);
  const { work } = extendFinalRoles(prepared);
  if (!work.some((w) => !w.endDate)) return -1;
  const funded = householdFundingTest({ ...prepared, work }, "simulation");
  for (const years of [1, 3, 5]) {
    const retirementDate = monthAt(prepared.retirementDate, years * 12);
    if (
      retirementDate.slice(0, 7) < prepared.endDate.slice(0, 7) &&
      funded({ retirementDate })
    )
      return years;
  }
  return -1;
}
type Trial = {
  gap: number;
  low: number;
  loss: number;
  delay: number;
  cost: number;
  paid: number;
  pv: number;
  skipped: boolean;
};
function summarise(rows: Trial[]) {
  const n = rows.length;
  const mean = (key: "cost" | "paid" | "pv" | "loss") =>
    rows.reduce((v, r) => v + r[key], 0) / n;
  const worst = rows
    .map((r) => r.loss)
    .sort((a, b) => b - a)
    .slice(0, Math.ceil(n * 0.05));
  const failures = rows.filter((r) => r.gap >= 0.005).length;
  return {
    failures,
    risk: (100 * failures) / n,
    depleted: (100 * rows.filter((r) => r.low < 0.005).length) / n,
    cost: mean("cost"),
    paid: mean("paid"),
    pv: mean("pv"),
    loss: mean("loss"),
    tail: worst.reduce((a, b) => a + b, 0) / worst.length,
    delays: [0, 1, 3, 5, -1].map(
      (y) => rows.filter((r) => r.delay === y).length,
    ),
    skipped: rows.some((r) => r.skipped),
  };
}
type Input = Study & { trials: number; mix: RiskMix };
function recordTrial(
  trial: HouseholdPlan,
  reference: ReturnType<typeof gaps>,
  cash: ReturnType<typeof cashEvents>,
  start: string,
  discount: number,
): Trial {
  const { premiums, payouts, events } = cash;
  const candidate = events.length ? overlay(trial, events) : trial;
  const outcome = events.length ? gaps(candidate) : reference;
  return {
    ...outcome,
    loss: reference.worth - outcome.worth,
    delay: outcome.gap >= 0.005 ? delay(candidate) : 0,
    cost: presentValue(premiums, start, 0),
    paid: presentValue(payouts, start, 0),
    pv: presentValue(payouts, start, discount),
  };
}
export async function insuranceRisk(
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  const { policy: p, plan, trials, mix, start } = input;
  if (!Number.isInteger(trials) || trials < 1 || trials > 2000)
    throw new Error("Choose up to 2,000 trials.");
  const dates = incidentMonths(input);
  const distribution = eventDistribution(input, dates);
  const policies = quotes(p);
  if (policies.some((q) => q.declinedPercent == null))
    throw new Error(
      "Enter a claim exclusion assumption for each quote, including zero if appropriate.",
    );
  const choices = options(p);
  const { paths, years } = commonMarketPaths(plan, mix, trials, 765408, 5);
  const tick = checkpoint(signal, progress),
    draw = randomDraw();
  const results = choices.map(() => [] as Trial[]);
  const fixed = book(input);
  let incidents = 0;
  for (const [index, path] of paths.entries()) {
    await tick(index, trials);
    const threshold = draw(),
      recovery = draw(),
      eligibility = draw();
    const date = dates[distribution.findIndex((v) => v > threshold)];
    const months = recoveryMonths(recovery, (p.recovery ?? 0) / 100, p.absent);
    const terms = date ? book(input, date, months, true) : fixed;
    if (date) incidents++;
    const excluded = policies.map(
      (q) => eligibility < (q.declinedPercent ?? 0) / 100,
    );
    const trial = {
      ...plan,
      monthlyRealReturns: path,
      preserveCashReturns: true,
    };
    const reference = gaps(trial);
    for (const [i, choice] of choices.entries()) {
      const cash = cashEvents(terms, choice.indices, !!date, excluded);
      results[i]!.push(
        recordTrial(trial, reference, cash, start, p.discount ?? 0),
      );
    }
  }
  const rows = choices.map((c, i) => ({ ...c, ...summarise(results[i]!) }));
  const maxRisk = p.maxRisk ?? 5;
  const best = rows
    .filter((r) => r.risk <= maxRisk)
    .sort((a, b) => a.cost - b.cost || a.tail - b.tail)[0];
  return {
    rows,
    incidents,
    years,
    trials,
    maxRisk,
    best,
    probability: distribution.at(-1) ?? 0,
  };
}
