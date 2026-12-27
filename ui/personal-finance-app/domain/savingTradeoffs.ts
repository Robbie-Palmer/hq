import { Decimal, minorUnits } from "finance-money";
import { calculatePensionAnnualAllowanceIncome } from "finance-tax-rules/annual-allowance";
import {
  type Jurisdiction,
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import type { WorkplacePensionEmployerPolicy } from "finance-tax-rules/workplace-pension";
import { roundMoney } from "./mortgageInvestmentSimulation";
import {
  type PensionTerms,
  payrollBreakdown,
  policyEmployer,
} from "./projectedPayroll";

export type SacrificeOffer = PensionTerms & {
  date: string;
  jurisdiction: Jurisdiction;
  gross: number;
  employee: number;
  employer: number;
  annualOtherDeductions?: number;
  employerMatch: number;
  policy?: WorkplacePensionEmployerPolicy;
  /** Additional employee contribution still eligible for matching, in pounds. */
  remainingMatchable?: number;
  isaUsed: number;
};

export function sacrificeQuote(
  offer: SacrificeOffer,
  extra: number,
  annualPensionInputs?: number,
) {
  const taxYear = ukTaxYearForDate(offer.date);
  const isaRule = ruleDataset.householdTax.find(
    (rule) => rule.taxYear === taxYear && rule.legalStatus === "enacted",
  );
  const employee = offer.employee + extra;
  const matched = Math.min(extra, offer.remainingMatchable ?? extra);
  if (!isaRule || extra < 0 || employee > offer.gross) return null;
  const at = (value: number) =>
    offer.policy
      ? policyEmployer(offer.date, offer.gross, value, offer.policy, offer)
      : null;
  const base = at(offer.employee);
  const next = at(employee);
  if (offer.policy && (base == null || next == null)) return null;
  const employerExtra = roundMoney(
    base != null && next != null ? next - base : matched * offer.employerMatch,
  );
  const employer = offer.employer + employerExtra;
  const current = payrollBreakdown(
    offer.date,
    offer.jurisdiction,
    offer.gross,
    offer.employee,
    offer.employer,
    offer.annualOtherDeductions,
  );
  const proposed = payrollBreakdown(
    offer.date,
    offer.jurisdiction,
    offer.gross,
    employee,
    employer,
    offer.annualOtherDeductions,
  );
  if (current == null || proposed == null) return null;
  const pensionInputs = annualPensionInputs ?? employee + employer;
  const allowance = calculatePensionAnnualAllowanceIncome(
    taxYear,
    {
      netIncomePence: minorUnits(new Decimal(offer.gross).minus(employee)),
      post8July2015SalarySacrificePence: minorUnits(employee),
      post8July2015FlexibleRemunerationPence: 0,
      reliefAtSourceNetContributionsPence: 0,
      claimedPensionReliefPence: 0,
      netPayContributionsPence: 0,
      otherMemberContributionsPence: 0,
      taxableLumpSumDeathBenefitsPence: 0,
    },
    [
      {
        id: "work",
        schemeId: "work",
        arrangement: "money-purchase",
        inputPence: minorUnits(pensionInputs),
      },
    ],
  );
  if (!allowance.available) return null;
  return {
    date: offer.date,
    cost: (current.takeHomePayPence - proposed.takeHomePayPence) / 100,
    taxSavingPence: current.incomeTaxPence - proposed.incomeTaxPence,
    niSavingPence:
      current.employeeNationalInsurancePence -
      proposed.employeeNationalInsurancePence,
    employerExtra,
    pension: roundMoney(employee + employer - offer.employee - offer.employer),
    taxYear,
    isaRule: isaRule.id,
    pensionRule: allowance.ruleId,
    taper: allowance.taperApplied,
    isaRoom: roundMoney(isaRule.isaAnnualAllowancePence / 100 - offer.isaUsed),
    pensionRoom: roundMoney(
      allowance.taperedAnnualAllowancePence / 100 - pensionInputs,
    ),
  };
}
