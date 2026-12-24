import { Decimal, minorUnits } from "finance-money";
import {
  type HouseholdPlan,
  optimiseWork,
  retirementMonths,
} from "finance-portfolio";
import {
  annualWorkplaceQuote,
  type Jurisdiction,
  type PensionContributionMethod,
} from "finance-tax-rules/historical-salary";
import type { WorkplacePensionEmployerPolicy } from "finance-tax-rules/workplace-pension";
import {
  type HouseholdScenario,
  HouseholdScenarioSchema,
  type RiskMix,
  type TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import { independentPaths, type SavingSettings } from "./householdOptimiser";
import { commonMarketPaths } from "./pairedRisk";
import { type PensionTerms, policyEmployer } from "./projectedPayroll";
import { statementPayroll } from "./scenarioComparison";
import { workHistory } from "./scenarioTimeline";
import { monthAt, monthDistance } from "./workSpending";

export type WorkTerms = PensionTerms & {
  unsupportedPayroll?: boolean;
  annualOtherDeductions?: number;
  memberId: string;
  name: string;
  gross: number;
  hours: string;
  pensions: string;
  employerPercent: number;
  policy?: WorkplacePensionEmployerPolicy;
  jurisdiction: Jurisdiction | "";
  method: PensionContributionMethod | "";
};

type Input = {
  plan: HouseholdPlan;
  scenario: HouseholdScenario;
  people: WorkTerms[];
  settings: SavingSettings;
  cashIds: string[];
  today: string;
  mix: RiskMix;
  start: string;
  gap?: number;
  first: string;
  last: string;
  objective: "earliest" | "leastWork";
};

function percentages(values: string, min: number, name: string) {
  const parts = values.split(",").map((v) => v.trim());
  if (
    parts.some(
      (v) => !/^\d+(\.\d{1,4})?$/.test(v) || Number(v) < min || Number(v) > 100,
    )
  )
    throw new Error(
      `${name} · Enter percentages from ${min} to 100 separated by commas.`,
    );
  return [...new Set(parts.map(Number))];
}

const percentOf = (gross: number, pct: number) =>
  minorUnits(new Decimal(gross).times(pct).div(100).toNumber()) / 100;

function quote(
  person: WorkTerms,
  today: string,
  hours: number,
  pension: number,
) {
  const { memberId, name, method, jurisdiction, policy, employerPercent } =
    person;
  if (
    !method ||
    !jurisdiction ||
    !Number.isFinite(person.gross) ||
    person.gross <= 0 ||
    !Number.isFinite(employerPercent) ||
    employerPercent < 0 ||
    employerPercent > 100
  )
    throw new Error(
      `${name} · Check gross pay, employer rate, tax region and pension method.`,
    );
  const gross = percentOf(person.gross, hours);
  const employee = percentOf(gross, pension);
  const employer = policy
    ? policyEmployer(today, gross, employee, policy, {
        ...person,
        annualPensionablePayPence:
          person.annualPensionablePayPence == null
            ? undefined
            : Math.round((person.annualPensionablePayPence * hours) / 100),
      })
    : percentOf(gross, employerPercent);
  if (employer == null) return;
  const pay = annualWorkplaceQuote(today, jurisdiction, gross, {
    annualEmployeePension: employee,
    annualEmployerPension: employer,
    pensionMethod: method,
    annualOtherDeductions: person.annualOtherDeductions,
  });
  if (!pay) return;
  return {
    memberId,
    earlier: 0,
    name,
    hours,
    pension,
    gross,
    employer,
    employee,
    monthlyTakeHome: Math.round(pay.takeHomePence / 12) / 100,
    monthlyPension: Math.round(pay.pensionPence / 12) / 100,
  };
}
type Choice = NonNullable<ReturnType<typeof quote>>;
type Winner = { pattern: Choice[]; date: string };
const eventId = (memberId: string) => `work-pattern-${memberId}`;

function checkMember({ scenario, plan, start }: Input, person: WorkTerms) {
  const { memberId, name } = person;
  if (person.unsupportedPayroll)
    throw new Error(
      `${name} · Unsupported payroll. Keep this person’s existing timeline.`,
    );
  const m = scenario.members.find((p) => p.memberId === memberId);
  if (
    !m ||
    m.stopDate <= start ||
    !plan.work.some((w) => w.memberId === memberId)
  )
    throw new Error(`${name} · Choose a switch before the current stop date.`);
  if (
    scenario.events?.some(
      (e) =>
        "memberId" in e &&
        e.memberId === memberId &&
        !(e.kind === "work" && e.id === eventId(memberId)),
    )
  )
    throw new Error(
      `${name} · Keep this person fixed or remove their other work changes from the draft.`,
    );
  if (plan.savingPolicy?.targets.some((t) => t.pension?.memberId === memberId))
    throw new Error(
      `${name} · Remove extra pension saving from the split first so contributions are counted once.`,
    );
  return m;
}

function personChoices(
  input: Input,
  person: WorkTerms,
  count: number,
  skipped: string[],
) {
  const member = checkMember(input, person);
  const hours = percentages(person.hours, 1, person.name);
  const pensions = percentages(person.pensions, 0, person.name);
  if (count * hours.length * pensions.length > 64)
    throw new Error(
      "Use fewer percentages to test up to 64 household combinations.",
    );
  const choices: Choice[] = [];
  for (const h of hours)
    for (const p of pensions) {
      const row = quote(person, input.today, h, p);
      if (!row) skipped.push(`${person.name} · ${h}% hours, ${p}% pension`);
      else choices.push(row);
    }
  if (!choices.length)
    throw new Error(
      `${person.name} · No valid payroll options. Check pension limits and earnings.`,
    );
  if (
    choices.some((c) => c.monthlyPension > 0) &&
    !input.plan.accounts.some(
      (a) =>
        a.id === member.pensionAccountId &&
        a.kind === "pension" &&
        a.accessibleFrom &&
        !a.excludeFromFi,
    )
  )
    throw new Error(
      `${person.name} · Choose a workplace pension and access date in the plan.`,
    );
  return choices;
}

function patternsFor(input: Input) {
  let patterns: Choice[][] = [[]];
  const skipped: string[] = [];
  if (
    !input.people.length ||
    new Set(input.people.map((p) => p.memberId)).size !== input.people.length
  )
    throw new Error("Select each worker once.");
  for (const person of input.people) {
    const choices = personChoices(input, person, patterns.length, skipped);
    patterns = patterns.flatMap((group) => choices.map((c) => [...group, c]));
  }
  const gap = input.gap ?? 0;
  if (!gap) return { patterns, skipped };
  if (
    input.people.length !== 2 ||
    !Number.isInteger(gap) ||
    gap < 1 ||
    gap > monthDistance(input.first, input.last)
  )
    throw new Error(
      "Choose two workers and a retirement window wide enough for both dates.",
    );
  if (patterns.length * 3 > 64)
    throw new Error(
      "Use fewer percentages to include both retirement orders within 64 patterns.",
    );
  return {
    patterns: patterns.flatMap((pair) => [
      pair,
      ...pair.map((early) =>
        pair.map((c) => (c === early ? { ...c, earlier: gap } : c)),
      ),
    ]),
    skipped,
  };
}

function workEvent(c: Choice, date: string): TimelineEvent {
  return {
    kind: "work",
    id: eventId(c.memberId),
    date,
    memberId: c.memberId,
    label: `${c.hours}% hours · ${c.pension}% employee pension`,
    monthlyTakeHome: c.monthlyTakeHome,
    monthlyPension: c.monthlyPension,
  };
}

export function workChanges(
  s: HouseholdScenario,
  start: string,
  { pattern, date }: Winner,
) {
  const ids = new Set(pattern.map((c) => c.memberId));
  const members = s.members.map((m) => {
    const c = pattern.find((c) => c.memberId === m.memberId);
    return c ? { ...m, stopDate: monthAt(date, -c.earlier) } : m;
  });
  const events = [
    ...(s.events ?? []).filter(
      (e) =>
        !(
          e.kind === "work" &&
          ids.has(e.memberId) &&
          e.id === eventId(e.memberId)
        ),
    ),
    ...pattern.map((c) => workEvent(c, start)),
  ];
  const parsed = HouseholdScenarioSchema.safeParse({
    ...s,
    name: s.name.trim() || "Trial",
    members,
    events,
  });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message);
  return { members, events };
}

// The supplied plan already contains the scenario's costs, transfers and later
// income. Rebuild only selected careers using the normal timeline interpreter.
function candidate(
  { scenario, plan, start, first }: Input,
  pattern: Choice[],
  date: string,
) {
  if (pattern.some((c) => monthAt(date, -c.earlier) < first)) return;
  const { members, events } = workChanges(scenario, start, { pattern, date });
  const work = members.flatMap((m) => {
    const roles = plan.work.filter((w) => w.memberId === m.memberId);
    const opening = roles[0];
    if (!opening || !pattern.some((c) => c.memberId === m.memberId))
      return roles;
    return workHistory(m, opening, events, []);
  });
  const retirementDate = members.reduce(
    (last, m) => (m.stopDate > last ? m.stopDate : last),
    date,
  );
  return {
    plan: statementPayroll({ ...plan, work, retirementDate }),
    workMonths:
      pattern.reduce(
        (sum, c) => sum + (monthDistance(start, date) - c.earlier) * c.hours,
        0,
      ) / 100,
  };
}

function searchDates({ plan, today, start, first, last, gap }: Input) {
  const months = retirementMonths(plan);
  if (
    !months.includes(start) ||
    start < today ||
    !months.includes(first) ||
    !months.includes(last) ||
    first <= start ||
    last < first
  )
    throw new Error(
      "Choose a future switch, then a retirement range within the forecast.",
    );
  const step = monthDistance(first, last) <= 11 ? 1 : 12;
  const dates = months.filter(
    (date) =>
      date >= first &&
      date <= last &&
      (monthDistance(first, date) % step === 0 ||
        date === last ||
        date.slice(0, 7) === plan.retirementDate.slice(0, 7)),
  );
  if (gap && monthDistance(first, last) >= gap) dates.push(monthAt(first, gap));
  if (new Set(dates).size > 16)
    throw new Error("Narrow the retirement window to at most 14 years.");
  return dates;
}

export async function jointStudy(
  input: Input,
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted();
  const { plan, settings, mix, cashIds, objective } = input;
  const dates = searchDates(input);
  const { patterns, skipped } = patternsFor(input);
  const { paths } = commonMarketPaths(plan, mix, 100, 362047, 5);
  const result = await optimiseWork(
    {
      plan: statementPayroll(plan),
      patterns,
      dates,
      cashIds,
      objective,
      paths,
      validationPaths: independentPaths(plan, mix, settings.validationTrials),
      minimumSuccess: settings.minimumSuccess,
      reserve: settings.essentialMonthly * settings.reserveMonths,
      project: (pattern, date) => candidate(input, pattern, date),
    },
    checkpoint(signal, progress),
  );
  return { ...result, skipped };
}
