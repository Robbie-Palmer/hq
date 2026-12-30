import { minorUnits as toPence } from "finance-money";
import { calculateHistoricalSalary } from "./historicalSalary";
import { ukTaxYearForDate } from "./payrollPeriods";
import type { Jurisdiction, PensionContributionMethod } from "./schema";
import { calculateWorkplacePension } from "./workplacePension";

export type SalaryPayroll = {
  annualEmployeePension: number;
  annualEmployerPension: number;
  pensionMethod: PensionContributionMethod;
  annualOtherDeductions?: number;
};


export function createSalaryBreakdownCalculator(
  effectiveDate: string,
  jurisdiction: Jurisdiction,
  payroll: SalaryPayroll,
){
  const employeePence = toPence(payroll.annualEmployeePension);
  const employerPence = toPence(payroll.annualEmployerPension);
  const otherDeductionsPence = toPence(payroll.annualOtherDeductions ?? 0);
  if (
    ![employeePence, employerPence, otherDeductionsPence].every(
      (amount) => Number.isSafeInteger(amount) && amount >= 0,
    )
  ) {
    return null;
  }

  const contribution = calculateWorkplacePension({
    effectiveDate,
    payPeriod: "monthly",
    annualGrossPayPence: Math.max(employeePence, 1),
    employee: {
      kind: "explicit-amount",
      taxTreatment: payroll.pensionMethod,
      grossAmountPence: employeePence,
    },
    employer: { kind: "explicit-amount", amountPence: employerPence },
  });
  if (!contribution.available) return null;

  const taxYear = ukTaxYearForDate(effectiveDate);
  const pension = {
    method: payroll.pensionMethod,
    employeeGrossContributionPence: contribution.employeeGrossContributionPence,
    employeeCashDeductionPence: contribution.employeeCashDeductionPence,
    salarySacrificePence: contribution.salarySacrificePence,
    employerContributionPence: contribution.employerContributionPence,
    providerTaxReliefPence: contribution.providerTaxReliefPence,
  };
  return (grossSalary:number) => {
    const contractualGrossPayPence = toPence(grossSalary);
    if (!Number.isSafeInteger(contractualGrossPayPence) || contractualGrossPayPence < employeePence) {
      return null;
    }
    const result = calculateHistoricalSalary({
      effectiveDate,
      taxYear,
      jurisdiction,
      contractualGrossPayPence,
      otherTaxableIncomePence: 0,
      otherDeductionsPence,
      nationalInsuranceCategory: "A",
      isCompanyDirector: false,
      pension,
      assumptions: [],
    });
    return result.available ? result.components : null;
  };
}

export function createMonthlySalaryTakeHomeCalculator(
  effectiveDate: string, jurisdiction: Jurisdiction, payroll: SalaryPayroll,
): ((grossSalary:number)=>number|null) | null {
  const calculate=createSalaryBreakdownCalculator(effectiveDate,jurisdiction,payroll);
  return calculate && ((grossSalary:number) => calculate(grossSalary)?.takeHomePayPence ?? null);
}

/** Finds the lowest whole-pound salary that meets the annual take-home target. */
export function grossSalaryAtTakeHome(
  takeHomePence: number,
  netAtSalary: (salary: number) => number | null,
  annualEmployeePension: number,
): number | null {
  if (!Number.isSafeInteger(takeHomePence) || takeHomePence < 0) return null;
  const minimum = Math.max(Math.ceil(takeHomePence / 100), Math.ceil(annualEmployeePension));
  const high = salaryBoundary(minimum, takeHomePence, netAtSalary);
  if (high == null) return null;
  // Monthly NI rounding and a whole-pound allowance step can briefly
  // reduce take-home at high - 1. Pay rises over each full £2 step.
  if (high - 2 >= minimum && (netAtSalary(high - 2) ?? -1) >= takeHomePence) return high - 2;
  return high;
}

function salaryBoundary(
  minimum: number,
  takeHomePence: number,
  netAtSalary: (salary: number) => number | null,
) {
  let low = minimum - 1;
  let high = Math.max(1, minimum * 2);
  for (;;) {
    if (!Number.isSafeInteger(high * 100)) return null;
    const net = netAtSalary(high);
    if (net == null) return null;
    if (net >= takeHomePence) break;
    low = high;
    high *= 2;
  }
  while (low + 1 < high) {
    const midpoint = Math.floor((low + high) / 2);
    const net = netAtSalary(midpoint);
    if (net == null) return null;
    if (net >= takeHomePence) high = midpoint;
    else low = midpoint;
  }
  return high;
}
