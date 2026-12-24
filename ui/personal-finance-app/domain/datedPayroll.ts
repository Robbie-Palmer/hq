import { addDays, formatISO, parseISO } from "date-fns";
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
import type { TaxProfile } from "./taxPosition";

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
  amounts: NonNullable<ReturnType<typeof salaryForecastAmounts>>,
) {
  const policy = role.employerPensionPolicy;
  if (!policy || policy.kind === "unknown") return null;
  if (role.employerPension && !activeContribution(role.employerPension, date))
    return null;
  return policyEmployer(date, gross, employee, policy, amounts);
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

export function canEstimatePay(
  role: SalaryHistoryRecord,
  profile: TaxProfile | undefined,
) {
  if (
    role.otherTaxableIncome ||
    role.isCompanyDirector ||
    profile?.isCompanyDirector
  )
    return false;
  if (
    profile &&
    (profile.residence !== "full-year-uk" || profile.hasTaxableBenefits)
  )
    return false;
  return [
    role.nationalInsuranceCategory,
    profile?.nationalInsuranceCategory,
  ].every((category) => !category || category.toUpperCase() === "A");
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
  const profile = data.taxPosition?.profiles.find((p) => p.memberId === id);
  const jurisdiction =
    profile?.jurisdiction ?? taxJurisdiction(role.jurisdiction);
  const amounts = salaryForecastAmounts(role, date);
  if (!jurisdiction || !amounts || !canEstimatePay(role, profile)) return [];
  const contribution = minorUnits(gross * rate) / 100;
  const matched = employerAmount(role, date, gross, contribution, amounts);
  const net = payrollBreakdown(
    date,
    jurisdiction,
    gross,
    contribution,
    matched ?? 0,
    amounts.annualOtherDeductions,
  );
  if (!net) return [];
  const changes: RecurringFlow[] = [];
  if (payChanged(pay, gross, employee, contribution))
    changes.push(annualAmount(pay, net.takeHomePayPence / 100, gross));
  if (employee) changes.push(annualAmount(employee, contribution));
  if (employer && matched != null && employer.startDate < role.effectiveStart)
    changes.push(annualAmount(employer, matched));
  return changes.map((flow) => ({
    ...flow,
    scheduleStart: flow.startDate,
    startDate: estimateStart(role, flow),
  }));
}

function estimateStart(role: SalaryHistoryRecord, flow: RecurringFlow) {
  const employee = role.employeePension?.effectiveStart;
  const start =
    employee && employee > role.effectiveStart ? employee : role.effectiveStart;
  const employer = role.employerPension?.effectiveStart;
  return flow.compensationKind === "employerPension" &&
    employer &&
    employer > start
    ? employer
    : start;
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
  if (!changes.size) return flows;
  return flows.flatMap((flow) => {
    const estimate = changes.get(flow.id);
    if (!estimate) return [flow];
    const endDate = formatISO(addDays(parseISO(estimate.startDate), -1), {
      representation: "date",
    });
    return [
      { ...flow, id: `recorded-before-raise-${flow.id}`, endDate },
      estimate,
    ];
  });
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
