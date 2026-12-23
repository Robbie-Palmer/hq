import { differenceInCalendarDays, parseISO } from "date-fns";
import { minorUnits } from "finance-money";
import {
  createMonthlySalaryTakeHomeCalculator,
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

export function payrollTakeHome(
  date: string,
  jurisdiction: Jurisdiction,
  gross: number,
  employee: number,
  employer: number,
) {
  const pence = createMonthlySalaryTakeHomeCalculator(date, jurisdiction, {
    annualEmployeePension: employee,
    annualEmployerPension: employer,
    pensionMethod: "salary-sacrifice",
  })?.(gross);
  return pence == null ? null : pence / 100;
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

export function datedSalary(
  history: readonly SalaryHistoryRecord[],
  from: string,
  to: string,
  sacrificeRate: number,
) {
  const records = salariesDuring(history, from, to);
  const days = (a: string, b: string) =>
    differenceInCalendarDays(parseISO(b), parseISO(a));
  const total = days(from, to) + 1;
  if (!coversOneJob(records, from)) return null;
  let sum = 0;
  for (const [i, r] of records.entries()) {
    if (
      r.currency !== "GBP" ||
      r.amountKind !== "annualSalary" ||
      r.grossPay == null
    )
      return null;
    const start = r.effectiveStart > from ? r.effectiveStart : from;
    const next = records[i + 1]?.effectiveStart;
    const duration = next ? days(start, next) : days(start, to) + 1;
    if (duration <= 0) return null;
    if (r.effectiveEnd && days(start, r.effectiveEnd) + 1 < duration)
      return null;
    sum += duration * r.grossPay;
  }
  const gross = sum / total;
  return { gross, employee: gross * sacrificeRate };
}
