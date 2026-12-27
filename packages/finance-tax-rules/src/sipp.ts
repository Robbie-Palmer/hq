import { minorUnits } from "finance-money";
import { calculatePensionAnnualAllowanceIncome } from "./annualAllowance";
import { ukTaxYearForDate } from "./payrollPeriods";
import { createMonthlySalaryTakeHomeCalculator, createSalaryBreakdownCalculator, type SalaryPayroll } from "./salaryTarget";
import type { Jurisdiction } from "./schema";
import { calculateWorkplacePension } from "./workplacePension";

export type SippPayroll = {
  method?: "netPay" | "reliefAtSource" | "salarySacrifice" | "none";
  date: string;
  jurisdiction: Jurisdiction;
  gross: number;
  employee: number;
  employer: number;
};

// Apply relief at source to the remaining salary after all salary sacrifice.
// This keeps NI fixed and lets payroll handle tax bands and allowance taper.
export function directSippQuote(pay: SippPayroll, monthlyCost: number, otherAnnualInputs = 0) {
  const { date, jurisdiction, employee, employer } = pay;
  const ras = pay.method === "reliefAtSource" ? employee : 0;
  const netPay = pay.method === "netPay" ? employee : 0;
  const sacrifice = employee - ras - netPay;
  const salary = minorUnits(pay.gross - sacrifice - netPay);
  const existing = minorUnits(ras);
  if (pay.method === "none" && employee) return;
  const takeHome = (annualEmployeePension: number) =>
    createMonthlySalaryTakeHomeCalculator(date, jurisdiction, {
      pensionMethod: "relief-at-source",
      annualEmployeePension: annualEmployeePension + ras,
      annualEmployerPension: sacrifice + employer,
    })?.(salary / 100);
  const before = takeHome(0);
  const budget = minorUnits(monthlyCost) * 12;
  if (!before || budget <= 0) return;
  const best = grossWithinBudget(takeHome, before, budget, Math.floor((salary - existing) / 12));
  const gross = best * 12;
  const after = takeHome(gross / 100);
  if (!best || after == null || Math.abs(before - after - budget) > 12) return;
  const contribution = calculateWorkplacePension({
    effectiveDate: date,
    payPeriod: "monthly",
    annualGrossPayPence: salary,
    employee: {
      kind: "explicit-amount",
      taxTreatment: "relief-at-source",
      grossAmountPence: gross + existing,
    },
    employer: { kind: "explicit-amount", amountPence: 0 },
  });
  if (!contribution.available) return;
  const total = minorUnits(employee + employer) + gross + minorUnits(otherAnnualInputs);
  const providerRelief = Math.round((contribution.providerTaxReliefPence * gross) / (gross + existing));
  if (!withinPayrollAllowance(date, salary, sacrifice, netPay, {
    net: contribution.employeeCashDeductionPence, gross: gross + existing,
  }, total)) return;
  return {
    gross: best / 100,
    providerRelief: Math.round(providerRelief / 12) / 100,
    claimedRelief: Math.round((gross - providerRelief - before + after) / 12) / 100,
  };
}

function grossWithinBudget(
  takeHome: (gross: number) => number | null | undefined,
  before: number,
  budget: number,
  maximum: number,
) {
  const affordable = (monthly: number) => {
    const after = takeHome((monthly * 12) / 100);
    return after != null && before - after <= budget;
  };
  let low = 1,
    high = maximum,
    best = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (!affordable(mid)) high = mid - 1;
    else {
      best = mid;
      low = mid + 1;
    }
  }
  // A £1 allowance restoration can make the next few pennies cheaper.
  // Beyond one £2 annual taper interval, even two £1 restorations at
  // the highest reviewed rate (48%) cannot offset the extra net cost.
  const step = Math.ceil(200 / 12);
  for (let candidate = Math.min(maximum, best + step); candidate > best + 1; candidate--) {
    if (affordable(candidate)) return candidate;
  }
  return best;
}

// Annual salary only. No carry forward, other income or flexible access.
function withinPayrollAllowance(
  date: string, salary: number, sacrifice: number, netPay: number,
  relief: { net: number; gross: number }, total: number,
) {
  const allowance = calculatePensionAnnualAllowanceIncome(
    ukTaxYearForDate(date),
    {
      netIncomePence: salary,
      post8July2015SalarySacrificePence: minorUnits(sacrifice),
      post8July2015FlexibleRemunerationPence: 0,
      reliefAtSourceNetContributionsPence: relief.net,
      reliefAtSourceGrossContributionsPence: relief.gross,
      claimedPensionReliefPence: 0,
      netPayContributionsPence: minorUnits(netPay),
      otherMemberContributionsPence: 0,
      taxableLumpSumDeathBenefitsPence: 0,
    },
    [{ id: "combined", schemeId: "combined", arrangement: "money-purchase", inputPence: total }],
  );
  return allowance.available && total <= allowance.taperedAnnualAllowancePence;
}

export function annualWorkplaceQuote(date: string, jurisdiction: Jurisdiction, gross: number, payroll: SalaryPayroll) {
  const pay = createSalaryBreakdownCalculator(date, jurisdiction, payroll)?.(gross);
  if (!pay) return;
  const { annualEmployeePension: employee, annualEmployerPension: employer, pensionMethod } = payroll;
  const sacrifice = pensionMethod === "salary-sacrifice" ? employee : 0;
  const netPay = pensionMethod === "net-pay" ? employee : 0;
  const relief = pensionMethod === "relief-at-source"
    ? { net: pay.memberPensionDeductionPence, gross: minorUnits(employee) }
    : { net: 0, gross: 0 };
  const pension = minorUnits(employee) + minorUnits(employer);
  if (!withinPayrollAllowance(date, minorUnits(gross - sacrifice - netPay), sacrifice, netPay, relief, pension)) return;
  return { takeHomePence: pay.takeHomePayPence, pensionPence: pension };
}
