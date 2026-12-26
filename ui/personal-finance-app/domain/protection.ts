import { Decimal, scaleAmount, settle, sumAmounts } from "finance-money";
import { type HouseholdPlan, statePensionMonth } from "finance-portfolio";
import { sicknessSupport } from "finance-tax-rules/sickness";
import {
  type HouseholdScenario,
  HouseholdScenarioSchema,
  ProtectionSchema,
  type TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { monthAt, monthDistance } from "./workSpending";

export type Cover = NonNullable<HouseholdScenario["protection"]>;
const month = (d: string) => `${d.slice(0, 7)}-01`;

export function initialCover(s: HouseholdScenario, start: string): Cover {
  const member =
    s.members.find(
      (m) => m.monthlyTakeHome && monthDistance(start, m.stopDate) > 1,
    ) ?? s.members[0];
  const months = member
    ? Math.max(1, Math.min(12, monthDistance(start, member.stopDate) - 1))
    : 12;
  return {
    type: "Income protection",
    memberId: member?.memberId ?? "",
    incident: monthAt(month(start), months),
    absent: 12,
    wait: 3,
    limit: 12,
    monthly: 0,
    premium: 0,
    lump: 0,
  };
}

function validateQuote(policy: Cover) {
  const parsed = ProtectionSchema.safeParse(policy);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Check ${issue?.path.join(" ")}. ${issue?.message}`);
  }
  return parsed.data;
}

function premiumPeriod(
  start: string,
  date: string,
  last: string,
  end: string,
  paid: number,
  policy: Cover,
) {
  const beforeIncident = Math.min(
    monthDistance(start, date) - 1,
    monthDistance(start, last),
  );
  const termMonths = Math.min(
    monthDistance(start, last),
    monthDistance(start, end),
  );
  let premiumMonths = beforeIncident;
  if (policy.premiumWaiver === "never") premiumMonths = termMonths;
  if (policy.premiumWaiver === "claim")
    premiumMonths = paid ? beforeIncident + policy.wait : termMonths;
  return { premiumMonths, termMonths };
}
function checkIncident(
  s: HouseholdScenario,
  start: string,
  { memberId, incident, absent, type, coverEnd }: Cover,
) {
  const member = s.members.find((m) => m.memberId === memberId);
  if (
    !member ||
    monthDistance(start, incident) < 1 ||
    monthDistance(incident, member.stopDate) < 1
  )
    throw new Error(
      "Choose an incident after the start month and before this person stops work.",
    );
  if (!absent && type !== "Life" && type !== "Critical illness")
    throw new Error("Enter at least one month off work.");
  if (coverEnd && monthDistance(start, coverEnd) < 1)
    throw new Error("Choose a last month of cover after the start month.");
  return member;
}
function terms(
  s: HouseholdScenario,
  start: string,
  policy: Cover,
  withinForecastOnly = false,
) {
  const {
    type,
    incident,
    absent,
    coverEnd,
    wait,
    limit,
    monthly,
    lump,
    lumpDelay = 0,
    benefitTaxPercent = 0,
  } = validateQuote(policy);
  const member = checkIncident(s, start, policy);
  const date = month(incident);
  const untilStop = monthDistance(date, member.stopDate);
  const lossMonths = type === "Life" ? untilStop : Math.min(absent, untilStop);
  const last = coverEnd ? month(coverEnd) : monthAt(date, untilStop - 1);
  const remaining = monthDistance(date, last) + 1;
  const expired = remaining <= 0;
  const recurring = type !== "Life" && type !== "Critical illness";
  const net = recurring
    ? settle(
        new Decimal(monthly)
          .times(new Decimal(100).minus(benefitTaxPercent))
          .div(100),
      )
    : 0;
  const duration =
    coverEnd && (type === "Income protection" || type === "Disability")
      ? Math.min(absent, monthDistance(date, s.endDate) + 1)
      : lossMonths;
  const paid = net
    ? Math.max(0, Math.min(duration - wait, limit, remaining - wait))
    : 0;
  let lumpDate = lump && !expired ? monthAt(date, lumpDelay) : undefined;
  if (lumpDate && lumpDate > month(s.endDate) && withinForecastOnly)
    lumpDate = undefined;
  else if (lumpDate && lumpDate > month(s.endDate))
    throw new Error("Extend the forecast to include the lump sum.");
  return {
    date,
    untilStop,
    lossMonths,
    expired,
    net,
    paid,
    lumpDate,
    ...premiumPeriod(start, date, last, s.endDate, paid, policy),
  };
}

function addAbsences(
  shared: TimelineEvent[],
  s: HouseholdScenario,
  policy: Cover,
  date: string,
  lossMonths: number,
) {
  const { type, memberId } = policy;
  // A break through the last working month keeps the original retirement
  // date. Moving that date to the incident would trigger retirement shocks.
  if (lossMonths)
    shared.push({
      id: crypto.randomUUID(),
      kind: "break",
      memberId,
      date,
      label: `${type} · time off`,
      through: monthAt(date, lossMonths - 1),
    });
  if (type === "Redundancy" && policy.both) {
    for (const other of s.members) {
      const months = Math.min(
        policy.absent,
        monthDistance(date, other.stopDate),
      );
      if (other.memberId !== memberId && months > 0)
        shared.push({
          id: crypto.randomUUID(),
          kind: "break",
          memberId: other.memberId,
          date,
          label: "Household job loss",
          through: monthAt(date, months - 1),
        });
    }
  }
}
// All three paths share a single earnings shock. Retained premiums stay in
// the original plan's accessible savings when the household self-insures.
export function protectionEvents(
  s: HouseholdScenario,
  start: string,
  policy: Cover,
  birth?: string,
  withinForecastOnly = false,
) {
  const {
    type,
    wait,
    lump,
    premium,
    initialCost = 0,
    monthlyCost = 0,
    sickPay = 0,
    sickMonths = 0,
  } = policy;
  const {
    date,
    untilStop,
    lossMonths,
    expired,
    net,
    paid,
    lumpDate,
    premiumMonths,
    termMonths,
  } = terms(s, start, policy, withinForecastOnly);
  const shared: TimelineEvent[] = [];
  const receipts: TimelineEvent[] = [];
  const costs: TimelineEvent[] = [];
  const cash = (
    list: TimelineEvent[],
    kind: "receipt" | "cost",
    label: string,
    value: number,
    from: string,
    months = 1,
  ) => {
    const amount = settle(value);
    if (!amount || !months) return;
    list.push({
      kind,
      id: crypto.randomUUID(),
      label: `${type} · ${label}`,
      amount,
      date: from,
      through: months > 1 ? monthAt(from, months - 1) : undefined,
    });
  };
  addAbsences(shared, s, policy, date, lossMonths);
  const sickness = statutorySupport(policy, s, date, untilStop, shared, birth);
  for (const payment of sickness?.payments ?? [])
    cash(
      shared,
      "receipt",
      `${payment.kind} after tax`,
      payment.net,
      monthAt(date, payment.from),
      payment.months,
    );
  cash(shared, "receipt", "existing lump sum", policy.existingLump ?? 0, date);
  cash(
    shared,
    "receipt",
    "other support",
    policy.support ?? 0,
    date,
    lossMonths,
  );
  if (type !== "Life" && type !== "Redundancy") {
    if (!!sickPay !== !!sickMonths)
      throw new Error("Enter both sick pay and how many months it lasts.");
    cash(
      shared,
      "receipt",
      "sick pay",
      sickPay,
      date,
      Math.min(lossMonths, sickMonths),
    );
  }
  cash(
    costs,
    "cost",
    "premiums",
    premium,
    monthAt(month(start), 1),
    premiumMonths,
  );
  if (lumpDate) cash(receipts, "receipt", "lump sum", lump, lumpDate);
  if (paid)
    cash(receipts, "receipt", "benefit", net, monthAt(date, wait), paid);
  cash(shared, "cost", "one-off expense", initialCost, date);
  cash(shared, "cost", "extra monthly spending", monthlyCost, date, lossMonths);

  const term: TimelineEvent[] = [];
  cash(term, "cost", "premiums", premium, monthAt(month(start), 1), termMonths);
  return {
    sickness,
    declinedCosts: policy.premiumWaiver === "claim" ? term : costs,
    shared,
    costs,
    receipts,
    term,
    fullPremiums: scaleAmount(settle(premium), termMonths),
    date,
    lossMonths,
    paid,
    net,
    expired,
    premiumMonths,
    lumpDate,
    firstPayment: paid ? monthAt(date, wait) : undefined,
    lastPayment: paid ? monthAt(date, wait + paid - 1) : undefined,
    premiums: scaleAmount(settle(premium), premiumMonths),
    benefits: sumAmounts(lumpDate ? settle(lump) : 0, scaleAmount(net, paid)),
  };
}

export function protectionScenarios(
  s: HouseholdScenario,
  start: string,
  policy: Cover,
  birth?: string,
  work: HouseholdPlan["work"] = [],
) {
  const { shared, costs, declinedCosts, receipts, term, ...details } =
    protectionEvents(s, start, policy, birth);
  const type = policy.type;
  const absences = new Set(
    shared.flatMap((event) => (event.kind === "break" ? [event.id] : [])),
  );
  const variant = (label: string, extra: TimelineEvent[], incident = true) => {
    // Same-month insurance receipts must reach cash before related costs.
    const combined = [
      ...extra,
      ...(incident ? shared : []),
      ...(s.events ?? []),
    ];
    const events = incident
      ? normaliseWorkEvents(combined, absences, work)
      : combined;
    const parsed = HouseholdScenarioSchema.safeParse({
      ...s,
      id: crypto.randomUUID(),
      protection: undefined,
      name: [type, label, s.name.trim()]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 120),
      events: events.length ? events : undefined,
    });
    if (!parsed.success)
      throw new Error(
        parsed.error.issues[0]?.message ?? "Check timeline events.",
      );
    return parsed.data;
  };
  return {
    withCover: variant("insured", [...costs, ...receipts]),
    without: variant("self-insured", []),
    excluded: variant("claim excluded", declinedCosts),
    noIncident: variant("no incident", term, false),
    ...details,
  };
}

type WorkEvent = Extract<TimelineEvent, { memberId: string }>;
type WorkBreak = Extract<WorkEvent, { kind: "break" }>;
type BreakSpan = { base: WorkBreak; through: string; credits: WorkBreak[] };

function normaliseWorkEvents(
  events: TimelineEvent[],
  generated: Set<string>,
  projectedWork: HouseholdPlan["work"],
) {
  const other = events.filter(
    (event): event is Exclude<TimelineEvent, WorkEvent> =>
      !("memberId" in event),
  );
  const members = Map.groupBy(
    events.filter((event): event is WorkEvent => "memberId" in event),
    (event) => event.memberId,
  );
  const workEvents = [...members.values()].flatMap((memberEvents) => {
    if (!memberEvents.some((event) => generated.has(event.id)))
      return memberEvents;
    const changes = memberEvents
      .filter((event) => event.kind !== "break")
      .sort((a, b) => a.date.localeCompare(b.date));
    const breaks = mergeBreaks(memberEvents).flatMap((span) =>
      splitBreak(span, changes, projectedWork),
    );
    return [...changes, ...breaks];
  });
  return [...other, ...workEvents].sort((a, b) => a.date.localeCompare(b.date));
}

function mergeBreaks(events: WorkEvent[]) {
  const spans: BreakSpan[] = [];
  const breaks = events
    .filter((event): event is WorkBreak => event.kind === "break")
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const leave of breaks) {
    const previous = spans.at(-1);
    if (previous && month(leave.date) <= monthAt(previous.through, 1)) {
      if (leave.through > previous.through) previous.through = leave.through;
      previous.credits.push(leave);
    } else {
      spans.push({ base: leave, through: leave.through, credits: [leave] });
    }
  }
  return spans;
}

function splitBreak(
  span: BreakSpan,
  changes: WorkEvent[],
  work: HouseholdPlan["work"],
) {
  const { base, through, credits } = span;
  const boundaries = changes
    .filter(
      (event) =>
        month(event.date) >= month(base.date) &&
        month(event.date) <= month(through),
    )
    .map((event) => ({ event, date: month(event.date) }));
  const segments: WorkBreak[] = [];
  let from = month(base.date);
  for (const { event, date } of boundaries) {
    const end = monthAt(date, -1);
    if (from <= end) segments.push(workBreak(base, from, end, segments.length));
    // A saved job may have an unpaid transition gap. Pause its projected role
    // when that role starts, while immediate work changes pause in-place.
    from = projectedRoleStart(event, work);
  }
  if (from <= month(through))
    segments.push(workBreak(base, from, month(through), segments.length));
  attachCredits(segments, credits);
  return segments;
}

function projectedRoleStart(event: WorkEvent, work: HouseholdPlan["work"]) {
  return month(
    work
      .filter(
        (period) =>
          period.memberId === event.memberId &&
          month(period.startDate) >= month(event.date),
      )
      .sort((a, b) => a.startDate.localeCompare(b.startDate))[0]?.startDate ??
      event.date,
  );
}

function attachCredits(segments: WorkBreak[], sources: WorkBreak[]) {
  const periods = sources.flatMap((source) =>
    source.niCredits ? [source.niCredits] : [],
  );
  const creditFrom = periods.reduce(
    (value, period) => (period.from < value ? period.from : value),
    periods[0]?.from ?? "",
  );
  const creditThrough = periods.reduce(
    (value, period) => (period.through > value ? period.through : value),
    periods[0]?.through ?? "",
  );
  const segment = segments.findLast((part) => part.date <= creditFrom);
  if (segment) segment.niCredits = { from: creditFrom, through: creditThrough };
}

function workBreak(
  base: WorkBreak,
  date: string,
  through: string,
  index: number,
): WorkBreak {
  return {
    ...base,
    id: index ? crypto.randomUUID() : base.id,
    date,
    through,
    niCredits: undefined,
  };
}

function statutorySupport(
  policy: Cover,
  s: HouseholdScenario,
  date: string,
  untilStop: number,
  shared: TimelineEvent[],
  birth?: string,
) {
  const settings = policy.sickness;
  if (!settings) return;
  if (
    s.currency !== "GBP" ||
    policy.sickPay ||
    policy.sickMonths ||
    policy.type === "Life" ||
    policy.type === "Redundancy"
  )
    throw new Error(
      "Use UK sickness estimates or manual sick pay, never both.",
    );
  const spa = birth && statePensionMonth(birth)?.startDate;
  const limits = [spa, settings.esaUntil].filter((d): d is string => !!d);
  if (settings.esa !== "none" && !limits.length)
    throw new Error(
      "Add a birth month in Settings or choose when ESA must stop.",
    );
  if (settings.weeklyPension && !settings.pensionFrom)
    throw new Error("Choose when private pension payments start.");
  const support = sicknessSupport({
    ...settings,
    incident: date,
    untilStop,
    months: Math.min(policy.absent, monthDistance(date, s.endDate) + 1),
    untilEsaEnd: Math.min(...limits.map((d) => monthDistance(date, d))),
    until25: birth ? 300 - monthDistance(`${birth}-01`, date) : undefined,
    pensionOffset: settings.pensionFrom
      ? monthDistance(date, settings.pensionFrom)
      : undefined,
  });
  const absence = shared[0];
  const { credits } = support;
  if (credits && absence?.kind === "break")
    absence.niCredits = {
      from: monthAt(date, credits.first),
      through: monthAt(date, credits.last),
    };
  return support;
}
