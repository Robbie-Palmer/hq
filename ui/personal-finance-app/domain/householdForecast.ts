import { addDays, formatISO, parseISO } from "date-fns";
import { Decimal, settle } from "finance-money";
import { memberAmount } from "finance-portfolio/ledger";
import { createMonthlySalaryTakeHomeCalculator } from "finance-tax-rules/historical-salary";
import type { AssetTrackerData } from "./assetTrackerData";
import {
  type Ownership,
  ownershipShare,
  personalOwnership,
  preferredCashAccount,
  salaryMemberId,
} from "./household";
import { taxJurisdiction } from "./jobMoveScenario";
import { policyEmployer } from "./projectedPayroll";
import { monthlyAmount, type RecurringFlow } from "./recurringFlow";
import {
  activeContribution,
  isOneOffPay,
  salaryForecastAmounts,
} from "./salaryCalculation";
import {
  annualisedGrossPay,
  currentSalaryHistory,
  type PensionContribution,
  type SalaryHistoryRecord,
} from "./salaryHistory";
import {
  dateWithinRange,
  EMPTY_TAX_POSITION,
  taxYearDates,
} from "./taxPosition";

function contribution(term: PensionContribution | undefined, gross: number) {
  if (!term || term.arrangement === "none") return 0;
  if (
    term.amount != null ||
    (term.basis !== "grossPay" && term.basis !== "unknown")
  )
    return null;
  return settle(new Decimal(gross).times(term.rate ?? 0));
}

function personalAccounts(data: AssetTrackerData, id: string) {
  return data.accounts.filter((a) => {
    const owner = data.ownership.accounts[a.id];
    return (
      !a.closedAt &&
      a.currency === "GBP" &&
      owner &&
      ownershipShare(owner, id) === 1
    );
  });
}

function payAccount(data: AssetTrackerData, id: string) {
  const preferred = preferredCashAccount(data, id);
  if (preferred) return preferred;
  const cash = personalAccounts(data, id).filter((a) => a.assetType === "cash");
  return cash.find((a) => /\bcurrent\b/i.test(a.name)) ?? cash[0];
}

type PayWindow = { from?: string; to?: string };
type PayPeriod = {
  role: SalaryHistoryRecord;
  startDate: string;
  endDate?: string;
  anchor: string;
};

function roleBoundaries(role: SalaryHistoryRecord) {
  const dates = [role.effectiveStart];
  const until = role.effectiveEnd && adjacentDay(role.effectiveEnd, 1);
  if (until) dates.push(until);
  for (const term of [role.employeePension, role.employerPension]) {
    if (term?.effectiveStart) dates.push(term.effectiveStart);
    if (term?.effectiveEnd) dates.push(adjacentDay(term.effectiveEnd, 1));
  }
  return dates.filter(
    (day) => day >= role.effectiveStart && (!until || day <= until),
  );
}

function solePayrollRole(jobs: SalaryHistoryRecord[], date: string) {
  const active = jobs.filter(
    (r) =>
      r.effectiveStart <= date && (!r.effectiveEnd || r.effectiveEnd >= date),
  );
  return active.length === 1 && active[0]?.currency === "GBP"
    ? active[0]
    : undefined;
}

function payrollBoundaries(jobs: SalaryHistoryRecord[], gap: PayWindow) {
  const cuts = new Set(jobs.flatMap(roleBoundaries));
  if (gap.from) cuts.add(gap.from);
  return [...cuts]
    .filter((day) => !gap.to || day <= gap.to)
    .sort((a, b) => a.localeCompare(b));
}

// Keep one monthly payday across pension changes and consecutive salary records.
// Only infer pay where the member has a single unambiguous role.
function payPeriods(
  data: AssetTrackerData,
  id: string,
  gap: PayWindow,
  asOf: string,
) {
  const { from } = taxYearDates(
    (data.taxPosition ?? EMPTY_TAX_POSITION).taxYear,
  );
  const jobs = currentSalaryHistory(data.salaryHistory ?? []).filter(
    (r) => !isOneOffPay(r) && salaryMemberId(r, data.household.members) === id,
  );
  const dates = payrollBoundaries(jobs, gap);
  const periods: PayPeriod[] = [];
  let previous: PayPeriod | undefined;
  for (const [index, startDate] of dates.entries()) {
    const role = solePayrollRole(jobs, startDate);
    if (!role) {
      previous = undefined;
      continue;
    }
    const next = dates[index + 1];
    const endDate = next ? adjacentDay(next, -1) : gap.to;
    const anchor: string =
      previous?.role.employmentId === role.employmentId
        ? previous.anchor
        : startDate;
    previous = { role, startDate, endDate, anchor };
    // Earlier boundaries establish the payday even when recorded pay covers them.
    if (gap.from && startDate < gap.from) continue;
    if (!endDate || endDate >= from || endDate >= asOf) periods.push(previous);
  }
  return periods;
}

function estimatedPension(
  role: SalaryHistoryRecord,
  gross: number,
  date: string,
) {
  const employeeTerm = activeContribution(role.employeePension, date);
  const arrangement = employeeTerm?.arrangement;
  const employee = contribution(employeeTerm, gross);
  if (
    employee == null ||
    arrangement === "reliefAtSource" ||
    arrangement === "other"
  )
    return null;
  const employerTerm = activeContribution(role.employerPension, date);
  const policy = role.employerPensionPolicy;
  const usePolicy =
    policy &&
    policy.kind !== "unknown" &&
    (!role.employerPension || employerTerm);
  const employer = usePolicy
    ? policyEmployer(
        date,
        gross,
        employee,
        policy,
        salaryForecastAmounts(role, date) ?? {},
      )
    : contribution(employerTerm, gross);
  if (employer == null) return null;
  return { employee, employer, arrangement };
}

function estimatePay(
  data: AssetTrackerData,
  id: string,
  displayName: string,
  asOf: string,
  { role, startDate, endDate, anchor }: PayPeriod,
) {
  const date = dateWithinRange(asOf, startDate, endDate);
  const gross = annualisedGrossPay(role);
  const jurisdiction =
    data.taxPosition?.profiles.find((p) => p.memberId === id)?.jurisdiction ??
    taxJurisdiction(role.jurisdiction);
  const cash = payAccount(data, id);
  if (!gross || !cash || !jurisdiction) return [];
  const pension = estimatedPension(role, gross, date);
  if (!pension) return [];
  const { employee, employer, arrangement } = pension;
  const pensions = personalAccounts(data, id).filter(
    (a) =>
      a.taxWrapper === "pension" ||
      (!a.taxWrapper && /\bpensions?\b/i.test(a.name)),
  );
  if (employee + employer > 0 && pensions.length !== 1) return [];
  const pensionMethod =
    arrangement === "salarySacrifice" ? "salary-sacrifice" : "net-pay";
  const net = createMonthlySalaryTakeHomeCalculator(date, jurisdiction, {
    annualEmployeePension: employee,
    annualEmployerPension: employer,
    pensionMethod,
  })?.(gross);
  if (!net) return [];
  const suffix = date === asOf ? "" : `:${startDate}`;
  const flows: RecurringFlow[] = [];
  const add = (
    kind: NonNullable<RecurringFlow["compensationKind"]>,
    name: string,
    annual: number,
    toAccountId: string,
  ) => {
    if (annual <= 0) return;
    flows.push({
      id: `estimated-pay:${id}:${kind}${suffix}`,
      projection: {
        kind: "payroll",
        memberId: id,
        method: pensionMethod,
        payAnchor: anchor,
      },
      name: `${displayName} · ${name} (estimate)`,
      currency: "GBP",
      frequency: "monthly",
      startDate,
      endDate,
      compensationKind: kind,
      amount: annual / 12,
      toAccountId,
      ...(kind === "takeHomeIncome" ? { grossAmount: gross / 12 } : {}),
    });
  };
  add("takeHomeIncome", "take-home", net / 100, cash.id);
  if (pensions[0]) {
    add("employeePension", "employee pension", employee, pensions[0].id);
    add("employerPension", "employer pension", employer, pensions[0].id);
  }
  return flows;
}

function adjacentDay(date: string, days: number) {
  return formatISO(addDays(parseISO(date), days), { representation: "date" });
}

// Fill only the gap containing today. A tax year can also include recorded pay
// from a previous role or a future change in contributions.
function payrollWindow(data: AssetTrackerData, id: string, date: string) {
  let from: string | undefined;
  let to: string | undefined;
  const recorded = data.recurringFlows.filter((f) => {
    if (!f.compensationKind || f.compensationKind === "sideIncome")
      return false;
    const owner = data.ownership.recurringFlows[f.id];
    return owner
      ? ownershipShare(owner, id) > 0
      : id === data.household.members[0]?.id;
  });
  for (const f of recorded) {
    if (f.startDate > date) {
      if (!to || f.startDate <= to) to = adjacentDay(f.startDate, -1);
    } else if (f.endDate && f.endDate < date) {
      if (!from || f.endDate >= from) from = adjacentDay(f.endDate, 1);
    } else return null;
  }
  return { from, to };
}

// Keep the derived payroll separate from transactions, backup exports and editable flows.
export function householdForecast(data: AssetTrackerData, date: string) {
  const recurringFlows = { ...data.ownership.recurringFlows };
  const stored = new Set(data.recurringFlows.map((f) => f.id));
  const estimates = data.household.members.flatMap(({ id, displayName }) => {
    const gap = payrollWindow(data, id, date);
    if (!gap) return [];
    const flows = payPeriods(data, id, gap, date).flatMap((period) =>
      estimatePay(data, id, displayName, date, period),
    );
    if (flows.some((flow) => stored.has(flow.id))) return [];
    for (const flow of flows) recurringFlows[flow.id] = personalOwnership(id);
    return flows;
  });
  return {
    ...data,
    ownership: { ...data.ownership, recurringFlows },
    recurringFlows: [...data.recurringFlows, ...estimates],
  };
}

function mortgageShares(
  data: AssetTrackerData,
  flow: RecurringFlow,
  owner: Extract<Ownership, { kind: "shared" }>,
  payment: number,
) {
  const source =
    flow.fromAccountId &&
    data.accounts.some((a) => a.id === flow.fromAccountId && !a.closedAt) &&
    data.ownership.accounts[flow.fromAccountId];
  return owner.shares.flatMap(({ memberId }) => {
    const allocate = memberAmount(owner, memberId);
    const amount = allocate(payment);
    const monthlyShare = allocate(monthlyAmount(flow));
    // A share below a penny per debit can still fund part of the monthly map.
    if (amount <= 0 && monthlyShare <= 0) return [];
    const name = data.household.members.find(
      (m) => m.id === memberId,
    )?.displayName;
    const fromAccountId =
      source && ownershipShare(source, memberId) > 0
        ? flow.fromAccountId
        : payAccount(data, memberId)?.id;
    return [
      {
        ...flow,
        memberId,
        id: `${flow.id}:share:${memberId}`,
        fromAccountId,
        amount,
        projection: {
          kind: "mortgage-share" as const,
          monthlyShare,
        },
        name: `${name} · mortgage share`,
      },
    ];
  });
}

// Allocate a shared scheduled payment by the flow's recorded shares. This is
// a funding illustration only. Keep the original debit in the ledger.
export function mortgageFunding(data: AssetTrackerData) {
  const recurringFlows = { ...data.ownership.recurringFlows };
  const ids = new Set(data.recurringFlows.map((f) => f.id));
  const flows = data.recurringFlows.flatMap((f) => {
    const ownership = recurringFlows[f.id];
    if (
      ownership?.kind !== "shared" ||
      !f.fromAccountId ||
      !f.amount ||
      f.conversion ||
      f.currency !== "GBP" ||
      !data.accounts.some(
        (a) => a.id === f.toAccountId && a.assetType === "mortgage",
      )
    )
      return [f];
    const parts = mortgageShares(data, f, ownership, f.amount);
    if (parts.some((part) => !part.fromAccountId || ids.has(part.id)))
      return [f];
    for (const part of parts) {
      ids.add(part.id);
      recurringFlows[part.id] = personalOwnership(part.memberId);
    }
    return parts.map(({ memberId: _, ...part }) => part);
  });
  return {
    ...data,
    ownership: { ...data.ownership, recurringFlows },
    recurringFlows: flows,
  };
}
