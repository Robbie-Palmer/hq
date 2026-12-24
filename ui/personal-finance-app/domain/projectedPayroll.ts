import {
  addDays,
  differenceInCalendarDays,
  formatISO,
  parseISO,
} from "date-fns";
import { minorUnits } from "finance-money";
import {
  createSalaryBreakdownCalculator,
  type Jurisdiction,
} from "finance-tax-rules/historical-salary";
import {
  calculateWorkplacePension,
  type WorkplacePensionContributionBasis,
  type WorkplacePensionEmployerPolicy,
  type WorkplacePensionRequest,
} from "finance-tax-rules/workplace-pension";
import { isOneOffPay } from "./salaryCalculation";
import type { SalaryHistoryRecord } from "./salaryHistory";

export type PensionTerms = {
  employeeBasis?: WorkplacePensionContributionBasis;
  pensionPayPeriod?: WorkplacePensionRequest["payPeriod"] | null;
  annualPensionablePayPence?: number;
};

function employeePayBasis(
  request: WorkplacePensionRequest,
  basis: WorkplacePensionContributionBasis,
) {
  if (basis === "gross-pay") return request.annualGrossPayPence;
  if (basis === "pensionable-pay") return request.annualPensionablePayPence;
  const result = calculateWorkplacePension(request);
  return result.available ? result.bases.qualifyingEarningsPence : null;
}

export function policyEmployer(
  date: string,
  gross: number,
  employee: number,
  policy: WorkplacePensionEmployerPolicy,
  { employeeBasis, pensionPayPeriod, annualPensionablePayPence }: PensionTerms,
) {
  if (
    pensionPayPeriod === null &&
    (employeeBasis === "qualifying-earnings" ||
      (policy.kind === "matching" && policy.basis === "qualifying-earnings"))
  )
    return null;
  const grossAmountPence = minorUnits(employee);
  const request: WorkplacePensionRequest = {
    effectiveDate: date,
    payPeriod: pensionPayPeriod ?? "monthly",
    annualGrossPayPence: minorUnits(gross),
    annualQualifyingEarningsPayPence: minorUnits(gross),
    annualPensionablePayPence,
    employee: {
      kind: "explicit-amount",
      grossAmountPence,
      taxTreatment: "salary-sacrifice",
    },
    employer: policy,
  };
  // Match tiers use the employee's rate, even when the employer applies
  // that rate to a different pay basis. Fixed contributions stay in cash.
  if (employeeBasis && policy.kind === "matching") {
    const basisPence = employeePayBasis(request, employeeBasis);
    if (!basisPence) return null;
    request.employee = {
      kind: "percentage",
      basis: employeeBasis,
      taxTreatment: "salary-sacrifice",
      rateBasisPoints: Math.min(
        10_000,
        Math.round((grossAmountPence * 10_000) / basisPence),
      ),
    };
  }
  const result = calculateWorkplacePension(request);
  return result.available ? result.employerContributionPence / 100 : null;
}

export function payrollBreakdown(
  date: string,
  jurisdiction: Jurisdiction,
  gross: number,
  employee: number,
  employer: number,
  annualOtherDeductions = 0,
) {
  return createSalaryBreakdownCalculator(date, jurisdiction, {
    annualEmployeePension: employee,
    annualOtherDeductions,
    annualEmployerPension: employer,
    pensionMethod: "salary-sacrifice",
  })?.(gross);
}

function salariesDuring(
  history: readonly SalaryHistoryRecord[],
  from: string,
  to: string,
) {
  return history
    .filter(
      (r) =>
        !isOneOffPay(r) &&
        r.effectiveStart <= to &&
        (!r.effectiveEnd || r.effectiveEnd >= from),
    )
    .toSorted((a, b) => a.effectiveStart.localeCompare(b.effectiveStart));
}

function coversOneJob(records: SalaryHistoryRecord[], from: string) {
  return (
    records.some((r) => r.effectiveStart <= from) &&
    new Set(records.map((r) => r.employmentId)).size === 1
  );
}

export function grossSacrificeRate(
  record: SalaryHistoryRecord,
  start: string,
  end: string,
) {
  const term = record.employeePension;
  if (
    term?.arrangement !== "salarySacrifice" ||
    term.basis !== "grossPay" ||
    (term.effectiveStart && term.effectiveStart > start) ||
    (term.effectiveEnd && term.effectiveEnd < end)
  )
    return null;
  return term.rate;
}

function salarySpan(
  record: SalaryHistoryRecord,
  next: SalaryHistoryRecord | undefined,
  from: string,
  to: string,
) {
  const start = record.effectiveStart > from ? record.effectiveStart : from;
  const end = next
    ? formatISO(addDays(parseISO(next.effectiveStart), -1), {
        representation: "date",
      })
    : to;
  if (end < start || (record.effectiveEnd && record.effectiveEnd < end))
    return null;
  return { start, end };
}

export function datedSalary(
  history: readonly SalaryHistoryRecord[],
  from: string,
  to: string,
  sacrificeRate: number | undefined,
  through = to,
) {
  const records = salariesDuring(history, from, to);
  const days = (a: string, b: string) =>
    differenceInCalendarDays(parseISO(b), parseISO(a));
  const total = days(from, to) + 1;
  if (!coversOneJob(records, from)) return null;
  let sum = 0;
  let sacrificed = 0;
  for (const [i, r] of records.entries()) {
    if (
      r.currency !== "GBP" ||
      r.amountKind !== "annualSalary" ||
      r.grossPay == null
    )
      return null;
    const span = salarySpan(r, records[i + 1], from, to);
    if (!span) return null;
    const rate = sacrificeRate ?? grossSacrificeRate(r, span.start, span.end);
    if (rate == null) return null;
    const covered = Math.max(
      0,
      days(span.start, through < span.end ? through : span.end) + 1,
    );
    sum += covered * r.grossPay;
    sacrificed += covered * r.grossPay * rate;
  }
  return { gross: sum / total, employee: sacrificed / total };
}
