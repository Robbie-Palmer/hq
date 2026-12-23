import { minorUnits } from "finance-money";
import type { AssetTrackerData } from "./assetTrackerData";
import { ownershipShare, salaryMemberId } from "./household";
import { taxJurisdiction } from "./jobMoveScenario";
import {
  datedSalary,
  grossSacrificeRate,
  payrollBreakdown,
  policyEmployer,
} from "./projectedPayroll";
import { monthlyAmount, type RecurringFlow } from "./recurringFlow";
import {
  activeContribution,
  isOneOffPay,
  salaryForecastAmounts,
} from "./salaryCalculation";
import {
  annualisedGrossPay,
  currentSalaryHistory,
  type SalaryHistoryRecord,
} from "./salaryHistory";

export function memberShare(
  data: AssetTrackerData,
  memberId: string,
  flow: RecurringFlow,
) {
  const ownership = data.ownership.recurringFlows[flow.id];
  return ownership
    ? ownershipShare(ownership, memberId)
    : Number(data.household.members[0]?.id === memberId);
}

function recordedPayments(
  data: AssetTrackerData,
  memberId: string,
  from: string,
  to: string,
) {
  const flows: RecurringFlow[] = data.recurringFlows.filter(
    (f) =>
      f.startDate <= to &&
      (!f.endDate || f.endDate >= from) &&
      memberShare(data, memberId, f) > 0,
  );
  function single(kind: RecurringFlow["compensationKind"]) {
    const matches = flows.filter((f) => f.compensationKind === kind);
    const [flow] = matches;
    if (!flow) return undefined;
    if (
      matches.length !== 1 ||
      !flow.amount ||
      flow.currency !== "GBP" ||
      flow.conversion ||
      flow.projection ||
      memberShare(data, memberId, flow) !== 1
    )
      return null;
    if (flow.startDate > from || (flow.endDate && flow.endDate < to))
      return null;
    return flow;
  }
  const pay = single("takeHomeIncome");
  const employee = single("employeePension");
  if (!pay || employee === null) return null;
  return { pay, employee, employer: single("employerPension") };
}

function memberHistory(
  data: AssetTrackerData,
  id: string,
  from: string,
  to: string,
) {
  return currentSalaryHistory(data.salaryHistory).filter(
    (r) =>
      !isOneOffPay(r) &&
      r.effectiveStart <= to &&
      (!r.effectiveEnd || r.effectiveEnd >= from) &&
      salaryMemberId(r, data.household.members) === id,
  );
}

function annualAmount(
  flow: RecurringFlow,
  annual: number,
  gross?: number,
): RecurringFlow {
  const periods = monthlyAmount({ ...flow, amount: 1 }) * 12;
  return {
    ...flow,
    name: `${flow.name} (salary estimate)`,
    amount: annual / periods,
    ...(gross == null ? {} : { grossAmount: gross / periods }),
  };
}

function employerAmount(
  role: SalaryHistoryRecord,
  date: string,
  gross: number,
  employee: number,
) {
  const policy = role.employerPensionPolicy;
  if (!policy || policy.kind === "unknown") return null;
  if (role.employerPension && !activeContribution(role.employerPension, date))
    return null;
  return policyEmployer(
    date,
    gross,
    employee,
    policy,
    salaryForecastAmounts(role, date) ?? {},
  );
}

function activeRole(
  data: AssetTrackerData,
  id: string,
  from: string,
  date: string,
) {
  const jobs = memberHistory(data, id, from, date);
  const role = jobs.at(-1);
  if (
    role?.currency !== "GBP" ||
    role.effectiveStart <= from ||
    (role.effectiveEnd && role.effectiveEnd < date)
  )
    return null;
  if (jobs.at(-2)?.effectiveStart === role.effectiveStart) return null;
  return jobs.every((r) => r.employmentId === role.employmentId) ? role : null;
}

function payChanged(
  pay: RecurringFlow,
  gross: number,
  employee: RecurringFlow | undefined,
  contribution: number,
) {
  if (pay.grossAmount == null) return true;
  const oldGross = monthlyAmount({ ...pay, amount: pay.grossAmount }) * 12;
  return (
    Math.abs(oldGross - gross) >= 1 ||
    (employee &&
      minorUnits(monthlyAmount(employee) * 12) !== minorUnits(contribution))
  );
}

function updatedPayments(data: AssetTrackerData, id: string, date: string) {
  const recorded = recordedPayments(data, id, date, date);
  if (!recorded) return [];
  const { pay, employee, employer } = recorded;
  const role = activeRole(data, id, pay.startDate, date);
  if (!role || (employee && role.effectiveStart <= employee.startDate))
    return [];
  const gross = annualisedGrossPay(role);
  const rate = grossSacrificeRate(role, date, date);
  if (!gross || rate == null) return [];
  const jurisdiction =
    data.taxPosition?.profiles.find((p) => p.memberId === id)?.jurisdiction ??
    taxJurisdiction(role.jurisdiction);
  if (!jurisdiction) return [];
  const contribution = minorUnits(gross * rate) / 100;
  const matched = employerAmount(role, date, gross, contribution);
  const net = payrollBreakdown(
    date,
    jurisdiction,
    gross,
    contribution,
    matched ?? 0,
  );
  if (!net) return [];
  const changes: RecurringFlow[] = [];
  if (payChanged(pay, gross, employee, contribution))
    changes.push(annualAmount(pay, net.takeHomePayPence / 100, gross));
  if (employee) changes.push(annualAmount(employee, contribution));
  if (employer && matched != null && employer.startDate < role.effectiveStart)
    changes.push(annualAmount(employer, matched));
  return changes;
}

// Reprice only the planning copy. Ledger amounts, dates and destinations stay intact.
export function forecastPayroll(data: AssetTrackerData, date: string) {
  const payments = data.household.members.flatMap(({ id }) =>
    updatedPayments(data, id, date),
  );
  return new Map(payments.map((f) => [f.id, f]));
}

export function withForecastPayroll(
  flows: RecurringFlow[],
  changes: ReadonlyMap<string, RecurringFlow>,
) {
  return changes.size
    ? flows.map((flow) => changes.get(flow.id) ?? flow)
    : flows;
}

// Only prorate a complete year for one job and a single pair of recorded
// payments. Incomplete evidence keeps the normal dated payment calculation.
export function taxYearPayroll(
  data: AssetTrackerData,
  id: string,
  from: string,
  to: string,
  through: string,
) {
  const payments = recordedPayments(data, id, from, to);
  if (!payments?.employee) return null;
  const jobs = memberHistory(data, id, from, to);
  const latest = jobs.at(-1);
  if (
    !latest ||
    latest.effectiveStart <= payments.pay.startDate ||
    latest.effectiveStart <= payments.employee.startDate
  )
    return null;
  const annual = datedSalary(jobs, from, to, undefined, through);
  if (!annual) return null;
  return {
    employeeId: payments.employee.id,
    employee: minorUnits(annual.employee),
    taxable: minorUnits(annual.gross - annual.employee),
  };
}
