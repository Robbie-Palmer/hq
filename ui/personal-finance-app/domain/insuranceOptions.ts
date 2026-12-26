import { sumAmounts } from "finance-money";
import {
  forecastMonths,
  type HouseholdPlan,
  type PlanFlow,
  simulateHousehold,
  statePensionMonth,
  type WorkPeriod,
} from "finance-portfolio";
import {
  type HouseholdScenario,
  type PolicyQuote,
  PolicyQuoteSchema,
  type TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { type Cover, protectionEvents } from "./protection";
import { statementPayroll } from "./scenarioComparison";
import { addCashFlows, withCredits } from "./scenarioTimeline";
import { monthAt, monthDistance } from "./workSpending";

export type Study = {
  s: HouseholdScenario;
  start: string;
  policy: Cover;
  plan: HouseholdPlan;
  birth?: string;
};
export function quotes(p: Cover) {
  const first = Object.fromEntries(
    Object.keys(PolicyQuoteSchema.shape).map((k) => [
      k,
      p[k as keyof PolicyQuote],
    ]),
  ) as PolicyQuote;
  return [first, ...(p.alternatives ?? [])];
}
export function quoteLabel(q: PolicyQuote, i: number) {
  return [String.fromCodePoint(65 + i), q.provider?.trim(), q.product?.trim()]
    .filter(Boolean)
    .join(" · ");
}
// Clear omitted optional terms too. An alternative must never inherit another
// provider's expiry, exclusions, benefit tax or claim assumptions.
export function withQuote(p: Cover, q: PolicyQuote): Cover {
  const shared = { ...p };
  for (const key of Object.keys(PolicyQuoteSchema.shape))
    Reflect.deleteProperty(shared, key);
  return { ...shared, ...q };
}
export function options(p: Cover) {
  const all = quotes(p);
  const sets = all.map((_, i) => [i]);
  if (p.combine) {
    for (let mask = 1; mask < 2 ** all.length; mask++) {
      const indices = all.flatMap((_, i) => (mask & (1 << i) ? [i] : []));
      if (indices.length > 1) sets.push(indices);
    }
  }
  return [[], ...sets].map((indices) => ({
    indices,
    label: indices.length
      ? indices.map((i) => quoteLabel(all[i]!, i)).join(" + ")
      : "Self-insure",
    premium: sumAmounts(0, ...indices.map((i) => all[i]!.premium)),
  }));
}
type Booking = ReturnType<typeof protectionEvents>;
export function book(
  { s, start, policy, birth }: Study,
  incident = policy.incident,
  absent = policy.absent,
  withinForecastOnly = false,
) {
  return quotes(policy).map((q) =>
    protectionEvents(
      s,
      start,
      { ...withQuote(policy, q), incident, absent },
      birth,
      withinForecastOnly,
    ),
  );
}

// Cut only the affected part of each role. An incident can straddle a job
// change, and any pay overrides remain indexed from the original plan start.
function pause(
  roles: WorkPeriod[],
  e: Extract<TimelineEvent, { kind: "break" }>,
) {
  const back = monthAt(e.through, 1);
  return roles.flatMap((w) => {
    if (
      w.memberId !== e.memberId ||
      w.startDate >= back ||
      (w.endDate && w.endDate <= e.date)
    )
      return [w];
    const parts: WorkPeriod[] = [];
    if (w.startDate < e.date) parts.push({ ...w, endDate: e.date });
    if (!w.endDate || w.endDate.slice(0, 7) > back.slice(0, 7))
      parts.push({ ...w, startDate: back });
    return parts;
  });
}
export function overlay(plan: HouseholdPlan, events: TimelineEvent[]) {
  const dates = (
    plan.periods?.map((period) => period.date) ?? forecastMonths(plan)
  ).filter((date) => date.slice(0, 7) > plan.startDate.slice(0, 7));
  const incoming: PlanFlow[] = [],
    outgoing: PlanFlow[] = [];
  let work = plan.work;
  for (const e of events) {
    if (e.kind === "break") work = pause(work, e);
    if (e.kind === "receipt" || e.kind === "cost")
      addCashFlows(e.kind === "receipt" ? incoming : outgoing, e, dates);
  }
  return {
    ...plan,
    work,
    statePensions: withCredits(plan, events),
    flows: [...incoming, ...plan.flows, ...outgoing],
  };
}
export function cashEvents(
  terms: Booking[],
  indices: number[],
  incident: boolean,
  declined: boolean[] = [],
) {
  const premiums = indices.flatMap((i) =>
    costsForPath(terms[i]!, incident, declined[i] ?? false),
  );
  const payouts = incident
    ? indices.flatMap((i) => (declined[i] ? [] : terms[i]!.receipts))
    : [];
  return {
    premiums,
    payouts,
    events: [...(incident ? terms[0]!.shared : []), ...premiums, ...payouts],
  };
}

function costsForPath(term: Booking, incident: boolean, declined: boolean) {
  if (!incident) return term.term;
  return declined ? term.declinedCosts : term.costs;
}
export function incidentMonths({ policy, s, start }: Study) {
  const stop = s.members.find((m) => m.memberId === policy.memberId)?.stopDate;
  if (!stop) throw new Error("Choose a person in this plan.");
  const n = monthDistance(start, stop) - 1;
  if (n < 1) throw new Error("Choose someone still working next month.");
  return Array.from({ length: n }, (_, i) =>
    monthAt(`${start.slice(0, 7)}-01`, i + 1),
  );
}
export function gaps(plan: HouseholdPlan) {
  const rows = simulateHousehold(statementPayroll(plan, true));
  if (rows.some((r) => r.ledger.unpostedIncome >= 0.005))
    throw new Error("Choose an accessible account for surplus income.");
  const atStop = rows.find(
    (r) => r.date.slice(0, 7) === plan.retirementDate.slice(0, 7),
  );
  if (!atStop)
    throw new Error("Choose a retirement month within the forecast.");
  return {
    worth: atStop.netWorth,
    gap: rows.reduce((n, r) => n + r.shortfall, 0),
    low: Math.min(
      ...rows
        .filter((r) => !r.openingSnapshot)
        .map((r) => r.accessible - (r.shortfallDebt ?? 0)),
    ),
    skipped: rows.some((r) => r.unallocated >= 0.005),
  };
}

// The selected case still drives the saved timeline. Vary only ESA, keeping
// insurance, SSP, the incident and any private pension income identical.
export function supportCases(input: Study) {
  const { policy, birth } = input;
  const settings = policy.sickness;
  const selected = settings?.esa;
  if (
    !settings ||
    (!settings.esaUntil && !(birth && statePensionMonth(birth)))
  ) {
    return [{ esa: selected, terms: book(input) }];
  }
  const cases: (typeof settings.esa)[] = ["none", "year", "support"];
  if (selected === "credits") cases.push(selected);
  return cases.map((esa) => ({
    esa,
    terms: book({
      ...input,
      policy: { ...policy, sickness: { ...settings, esa } },
    }),
  }));
}
