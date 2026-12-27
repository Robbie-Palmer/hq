import { scaleAmount, sumAmounts } from "finance-money";
import {
  forecastMonths,
  type HouseholdPlan,
  type PlanFlow,
  type WorkPeriod,
} from "finance-portfolio";
import { evaluateConsultancyComparison } from "personal-finance-contracts/consultancy-comparison";
import type {
  HouseholdScenario,
  TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import {
  calculateJobMoveCompensation,
  type JobMoveScenario,
} from "./jobMoveScenario";
import { monthAt } from "./workSpending";

type Person = HouseholdScenario["members"][number];
type Employment = Extract<TimelineEvent, { memberId: string }>;
type Move = Extract<TimelineEvent, { kind: "move" }>;
const month = (d: string) => d.slice(0, 7);

export function consultancyReport(
  e: Extract<Employment, { kind: "consultancy" }>,
) {
  const result = evaluateConsultancyComparison(
    {
      dayRate: e.dayRate,
      workingDaysPerWeek: e.daysPerWeek,
      salariedWeeksOff: e.weeksOff,
      annualCosts: e.annualCosts,
      directorSalary: e.directorSalary,
      salariedRole: "current",
    },
    e.jurisdiction,
    scaleAmount(e.monthlyPension, 12),
  );
  if (!result.available || !result.report) {
    const issue = result.issues.find(
      (i) => i.state === "unsupported" || i.state === "needs-review",
    );
    throw new Error(
      `${e.label} · ${issue?.detail ?? "Check company costs, pension and director salary."}`,
    );
  }
  return result.report;
}
export function consultancyTaxes({
  household,
  profit,
  payroll,
}: ReturnType<typeof consultancyReport>) {
  return {
    personal:
      (household.incrementalPersonalTaxPence -
        payroll.employeeNationalInsurancePence) /
      100,
    ni: payroll.employeeNationalInsurancePence / 100,
    company: profit.corporationTax.corporationTaxPence / 100,
    employer: payroll.employerNiPence / 100,
  };
}
function consultancyPay(e: Extract<Employment, { kind: "consultancy" }>) {
  return consultancyReport(e).household.spendableCashPence / 100;
}

function newRole(
  person: Person,
  e: Exclude<Employment, { kind: "break" }>,
  jobs: readonly JobMoveScenario[],
): WorkPeriod {
  const memberId = person.memberId;
  if (e.kind === "job") {
    const job = jobs.find((j) => j.id === e.jobId);
    if (!job) throw new Error("Select a saved job.");
    if (month(job.roleStartDate ?? e.date) >= month(person.stopDate))
      throw new Error(`${e.label} must start before retirement.`);
    const pay = calculateJobMoveCompensation(job);
    const annualPension = sumAmounts(
      pay.annualEmployeePensionContribution,
      pay.annualEmployerPensionContribution,
    );
    if (annualPension && !person.pensionAccountId)
      throw new Error(`${e.label} · Select a pension account.`);
    return {
      memberId,
      startDate: job.roleStartDate ?? e.date,
      annualNetPay: pay.annualTakeHomePay,
      annualPension,
      pensionAccountId: person.pensionAccountId,
    };
  }
  return {
    memberId,
    startDate: e.date,
    annualNetPay:
      e.kind === "work"
        ? scaleAmount(e.monthlyTakeHome, 12)
        : consultancyPay(e),
    annualPension: scaleAmount(e.monthlyPension, 12),
    pensionAccountId: person.pensionAccountId,
  };
}

export function workHistory(
  person: Person,
  opening: WorkPeriod,
  events: TimelineEvent[],
  jobs: readonly JobMoveScenario[],
) {
  const periods: WorkPeriod[] = [];
  let current = opening;
  for (const e of events) {
    if (!("memberId" in e) || e.memberId !== person.memberId) continue;
    if (current !== opening && month(e.date) < month(current.startDate)) {
      if (e.kind !== "break")
        throw new Error(`${e.label} overlaps the gap before the next job.`);
      if (month(e.through) >= month(current.startDate))
        current = {
          ...current,
          startDate: monthAt(`${e.through.slice(0, 7)}-01`, 1),
        };
      continue;
    }
    periods.push({ ...current, endDate: e.date });
    current =
      e.kind === "break"
        ? { ...current, startDate: monthAt(`${e.through.slice(0, 7)}-01`, 1) }
        : newRole(person, e, jobs);
  }
  periods.push({ ...current, endDate: person.stopDate });
  // Build the full history first so a break can resume a role that began
  // before the latest balances. Project each role from the opening balance onward.
  return periods
    .map((w) =>
      w.startDate < opening.startDate
        ? { ...w, startDate: opening.startDate }
        : w,
    )
    .filter((w) => !w.endDate || month(w.startDate) < month(w.endDate));
}

function mortgagesForSale(linked: string[] = [], selected?: string) {
  if (!linked.length) return selected ? [selected] : [];
  if (selected && !linked.includes(selected))
    throw new Error("Check the mortgage linked to the home being sold.");
  return linked;
}

function moveDate(plan: HouseholdPlan, e: Move) {
  if (month(e.date) <= month(plan.startDate))
    throw new Error(`${e.label} · Choose a month after the opening balances.`);
  if (!plan.periods) return e.date;
  const period = plan.periods.find((p) => month(p.date) === month(e.date));
  if (!period)
    throw new Error(`${e.label} · Choose a month with a forecast statement.`);
  return period.date;
}

function housingReleaseFor(plan: HouseholdPlan, propertyId: string) {
  return [...plan.flows, ...(plan.periods?.flatMap((p) => p.flows) ?? [])].some(
    (f) => f.housingRelease?.sourcePropertyAccountId === propertyId,
  );
}

function addMoveFlow(plan: HouseholdPlan, flow: PlanFlow) {
  const period = plan.periods?.find((p) => p.date === flow.date);
  if (period) period.flows.push(flow);
  else plan.flows.push(flow);
}

function removeLaterLoanPayments(
  plan: HouseholdPlan,
  loans: string[],
  date: string,
) {
  const keep = (flow: PlanFlow, periodDate = flow.date) =>
    !flow.debtId ||
    !loans.includes(flow.debtId) ||
    month(periodDate) <= month(date);
  plan.flows = plan.flows.filter((flow) => keep(flow));
  plan.periods = plan.periods?.map((period) => ({
    ...period,
    flows: period.flows.filter((flow) => keep(flow, period.date)),
  }));
}

function moveHome(
  plan: HouseholdPlan,
  e: Move,
  linkedMortgages: readonly string[],
) {
  const date = moveDate(plan, e);
  const property = plan.accounts.find(
    (a) => a.id === e.propertyId && a.kind === "property",
  );
  const cash = plan.accounts.find(
    (a) => a.id === e.cashId && a.kind === "cash",
  );
  if (
    !property ||
    !cash ||
    (e.mortgageId &&
      !plan.accounts.some((a) => a.id === e.mortgageId && a.isMortgage))
  )
    throw new Error("Check the home, mortgage and cash accounts for the move.");
  if (housingReleaseFor(plan, property.id))
    throw new Error(
      "This home already has a sale in the plan. Review the housing assumptions.",
    );
  if (e.retain) {
    const id = `replacement:${e.id}`;
    if (
      !plan.properties?.some(
        (p) =>
          p.id === property.id &&
          p.history.findLast((h) => month(h.date) <= month(date))?.use ===
            "rental" &&
          (!p.sale || month(p.sale.date) > month(date)),
      )
    )
      throw new Error(
        "In Recorded properties, set this home to let from the move month.",
      );
    if (e.replacementPrice)
      plan.accounts.push({
        ...property,
        id,
        name: "Replacement home",
        balance: 0,
        returnChanges: undefined,
      });
    addMoveFlow(plan, {
      date,
      label: e.label,
      accountId: cash.id,
      amount: -(e.replacementPrice + e.tax + e.fees),
      replacement: {
        id,
        value: e.replacementPrice,
        tax: e.tax,
        fees: e.fees,
      },
    });
    return;
  }
  const recorded = plan.properties?.find((p) => p.id === property.id);
  if (recorded?.sale || recorded?.history.some((h) => h.use !== "home"))
    throw new Error(
      "Use Recorded properties to sell a property with changes of use. Remove the separate sale from Move home.",
    );
  plan.properties = plan.properties?.filter((p) => p.id !== property.id);
  const loans = mortgagesForSale(
    [...new Set([...linkedMortgages, ...(recorded?.mortgageIds ?? [])])],
    e.mortgageId,
  );
  removeLaterLoanPayments(plan, loans, date);
  addMoveFlow(plan, {
    date,
    label: e.label,
    amount: 0,
    housingRelease: {
      id: e.label,
      date,
      sourcePropertyAccountId: property.id,
      destinationAccountId: cash.id,
      grossProceeds: e.salePrice,
      retainedHousingValue: e.replacementPrice,
      tax: e.tax,
      fees: e.fees,
      liabilitySettlements: loans.map((accountId) => ({
        accountId,
        amount: Number.MAX_SAFE_INTEGER,
      })),
    },
  });
}

function applyMove(
  plan: HouseholdPlan,
  scenario: HouseholdScenario,
  event: Move,
  linkedMortgages: readonly string[],
  dates: string[],
  rentThrough: string,
) {
  if (scenario.scopeMemberId)
    throw new Error("Move home from the household view, not a member view.");
  moveHome(plan, event, linkedMortgages);
  if (!event.replacementPrice && event.monthlyRent)
    addCashFlows(
      plan.flows,
      {
        ...event,
        kind: "cost",
        label: `${event.label} rent`,
        amount: event.monthlyRent,
        through: rentThrough,
      },
      dates,
    );
}

// All monetary changes are expressed in today's money. A work event replaces
// only that person's role. A break pauses it through the last month selected.
export function applyTimeline(
  base: HouseholdPlan,
  s: HouseholdScenario,
  jobs: readonly JobMoveScenario[],
  moveMortgages: Readonly<Record<string, readonly string[]>> = {},
) {
  if (!s.events?.length) return base;
  const events = [...s.events].sort((a, b) => a.date.localeCompare(b.date));
  const dates = (
    base.periods?.map((p) => p.date) ?? forecastMonths(base)
  ).filter((date) => month(date) > month(base.startDate));
  const plan = {
    ...base,
    accounts: [...base.accounts],
    properties: base.properties ? [...base.properties] : undefined,
    periods: base.periods?.map((p) => ({ ...p, flows: [...p.flows] })),
    statePensions: withCredits(base, events),
    flows: [...base.flows],
  };
  plan.work = s.members.flatMap((p) => {
    const opening = base.work.find((w) => w.memberId === p.memberId);
    if (!opening) throw new Error("Missing work history for scenario member.");
    return workHistory(p, opening, events, jobs);
  });
  // Apply receipts before costs on the same statement, regardless of event order.
  const incoming: PlanFlow[] = [];
  for (const [index, e] of events.entries()) {
    if (e.kind === "move") {
      const nextMove = events
        .slice(index + 1)
        .find((candidate) => candidate.kind === "move");
      applyMove(
        plan,
        s,
        e,
        moveMortgages[e.propertyId] ?? [],
        dates,
        nextMove ? monthAt(nextMove.date, -1) : s.endDate,
      );
    }
    if (e.kind !== "cost" && e.kind !== "receipt") continue;
    addCashFlows(e.kind === "receipt" ? incoming : plan.flows, e, dates);
  }
  plan.flows = [...incoming, ...plan.flows];
  return plan;
}

export function addCashFlows(
  flows: PlanFlow[],
  e: Extract<TimelineEvent, { amount: number }>,
  dates: string[],
) {
  for (const date of dates) {
    if (month(date) < month(e.date) || month(date) > month(e.through ?? e.date))
      continue;
    flows.push({
      date,
      label: e.label,
      amount: e.kind === "cost" ? -e.amount : e.amount,
    });
  }
}

// Credits can run beyond employment. Both the preview and a saved copy
// attach them to the claimant, without creating a fictitious paid role.
export function withCredits(plan: HouseholdPlan, events: TimelineEvent[]) {
  return plan.statePensions?.map((p) => {
    const credits = events.flatMap((e) =>
      e.kind === "break" && e.memberId === p.memberId && e.niCredits
        ? [e.niCredits]
        : [],
    );
    return credits.length
      ? { ...p, creditPeriods: [...(p.creditPeriods ?? []), ...credits] }
      : p;
  });
}
