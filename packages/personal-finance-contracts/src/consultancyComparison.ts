import { Decimal, minorUnits as toPence } from "finance-money";
import {
  createMonthlySalaryTakeHomeCalculator,
  grossSalaryAtTakeHome,
  type Jurisdiction,
  type SalaryPayroll,
} from "finance-tax-rules/historical-salary";
import {
  ConsultancyComparisonSchema,
  type ConsultancyComparison,
  MAX_CONSULTANCY_DAY_RATE,
} from "./jobMoveScenario";
import {
  SUPPORTED_LIMITED_COMPANY_TAX_YEAR,
  ukLimitedCompanyRuleSet,
} from "./limitedCompanyRules";
import {
  evaluateLimitedCompanyScenario,
  LIMITED_COMPANY_SCENARIO_VERSION,
  type LimitedCompanyScenarioInput,
} from "./limitedCompanyScenario";
import {
  FULL_OWNERSHIP_BASIS_POINTS,
  SIDE_INCOME_CONTRACT_VERSION,
  SIDE_INCOME_CURRENCY,
  SIDE_INCOME_JURISDICTION,
  type FinancialFact,
} from "./sideIncome";

export const CONSULTANCY_TAX_YEAR = SUPPORTED_LIMITED_COMPANY_TAX_YEAR;
const taxYearStart = Number(CONSULTANCY_TAX_YEAR.slice(0, 4));
export const CONSULTANCY_YEAR_START = `${taxYearStart}-04-06`;
const companyYearStart = `${taxYearStart}-04-01`;
const endsOn = `${taxYearStart + 1}-03-31`;
export const DEFAULT_DIRECTOR_SALARY =
  ukLimitedCompanyRuleSet.payroll.primaryThresholdPence / 100;

const ownerId = "consultancy-owner";
const activityId = "consultancy-activity";
const companyId = "consultancy-company";
const periodId = "consultancy-year";
const recordedAt = `${endsOn}T00:00:00.000Z`;
const country = SIDE_INCOME_JURISDICTION;
const money = (minorUnits: number) => ({
  minorUnits,
  currency: SIDE_INCOME_CURRENCY,
  jurisdiction: country,
});

function companyFact(
  kind: "gross-revenue" | "business-cost",
  amountPence: number,
): FinancialFact {
  return {
    id: kind,
    kind,
    amount: money(amountPence),
    owner: { kind: "activity", activityId },
    activityId,
    businessId: companyId,
    occurredOn: endsOn,
    taxYear: CONSULTANCY_TAX_YEAR,
    unit: "total",
    status: "forecast",
    lineage: {
      kind: "derived",
      sourceId: kind,
      sourceRevision: "1",
      observedAt: recordedAt,
      recordedAt,
      parentRecordIds: [],
    },
  };
}

function companyInput(
  comparison: ConsultancyComparison,
  jurisdiction: Jurisdiction,
  revenuePence: number,
  pensionPence: number,
  dividendPence: number,
): LimitedCompanyScenarioInput {
  const costsPence = toPence(comparison.annualCosts);
  const vatRegistered =
    revenuePence > ukLimitedCompanyRuleSet.vat.registrationThresholdPence;
  const ownershipDates = { effectiveFrom: companyYearStart, effectiveTo: null };
  return {
    scenarioVersion: LIMITED_COMPANY_SCENARIO_VERSION,
    evaluatedOn: endsOn,
    companyId,
    ownerPersonId: ownerId,
    incomeTaxJurisdiction: jurisdiction,
    openingCompanyCashPence: 0,
    openingDistributableReservesPence: 0,
    companiesInAssociatedGroup: 1,
    sideIncomeCase: {
      contractVersion: SIDE_INCOME_CONTRACT_VERSION,
      id: "consultancy-comparison",
      householdId: "consultancy-household",
      recordedAt,
      people: [{
        id: ownerId,
        taxResidence: { status: "resident", jurisdiction: country, ...ownershipDates },
      }],
      activities: [{
        id: activityId,
        label: "Consultancy",
        kind: "contracting-services",
        startedOn: companyYearStart,
        endedOn: endsOn,
        expectedVolatility: { status: "unknown" },
      }],
      businesses: [{
        id: companyId,
        name: "Consultancy company",
        structure: "uk-limited-company",
        jurisdiction: country,
        incorporatedOn: companyYearStart,
      }],
      activityOwnerships: [{ activityId, businessId: companyId, ...ownershipDates }],
      businessOwnerships: [{
        businessId: companyId,
        personId: ownerId,
        ownershipBasisPoints: FULL_OWNERSHIP_BASIS_POINTS,
        ...ownershipDates,
      }],
      customerArrangements: [{
        id: "consultancy-engagement",
        activityId,
        customerJurisdiction: country,
        engagementKind: "time-based-assignment",
        connectedParty: false,
        currentEmployerRelated: false,
        clientCategory: "unknown",
        offPayrollAssessment: "outside",
        contractStartedOn: companyYearStart,
        contractEndedOn: endsOn,
        expectedHoursPerWeek: null,
        expectedWorkingDaysPerYear: null,
      }],
      employmentArrangements: [],
      financialFacts: [
        companyFact("gross-revenue", revenuePence),
        companyFact("business-cost", costsPence),
      ],
      vatPositions: [{
        businessId: companyId,
        assessedOn: endsOn,
        trailingTwelveMonthTaxableTurnover: money(revenuePence),
        expectedNextThirtyDayTaxableTurnover: money(0),
        allSuppliesExemptOrOutOfScope: false,
      }],
      mtdQualifyingIncome: [],
      preferences: {
        plannedWithdrawalFactIds: [],
        retainedProfitIntention: "withdraw",
        liabilityProtection: "undecided",
        administrationTolerance: "undecided",
      },
    },
    companyPeriods: [{
      id: periodId,
      taxYear: CONSULTANCY_TAX_YEAR,
      accountingPeriodStartsOn: companyYearStart,
      accountingPeriodEndsOn: endsOn,
      revenueFactIds: ["gross-revenue"],
      expenseTreatments: [{
        factId: "business-cost",
        corporationTaxTreatment: "allowable",
        category: "other",
      }],
      exemptDistributionsReceivedPence: 0,
      cash: {
        tradeReceiptsExcludingVatPence: revenuePence,
        expensePaymentsExcludingVatPence: costsPence,
        outputVatReceivedPence: 0,
        inputVatPaidPence: 0,
        corporationTaxPaidPence: 0,
        vatPaidToHmrcPence: 0,
      },
      // VAT collected and paid is outside this annual, VAT-exclusive comparison.
      vat: {
        registrationStatus: vatRegistered ? "registered" : "not-registered",
        schemeUse: "continuing",
        scheme: vatRegistered ? "standard-accrual" : "none",
        taxableTurnoverPence: revenuePence,
        outputVatPence: 0,
        recoverableInputVatPence: 0,
        flatRatePercentageBasisPoints: null,
        limitedCostBusiness: "unknown",
        flatRateCapitalInputVatPence: 0,
        flatRateCapitalPurchaseGrossPence: 0,
        allReturnsAndPaymentsUpToDate: "yes",
        hasExcludedCashAccountingTransactions: "no",
        periodEndsOn: endsOn,
      },
      administrationHours: 0,
    }],
    strategies: [{
      id: "withdraw-profit",
      label: "Take salary and distribute remaining profit",
      periodPlans: [{
        companyPeriodId: periodId,
        salaryPence: toPence(comparison.directorSalary),
        dividendPence,
        employerPensionContributionPence: pensionPence,
        employerPensionReliefEligibility: "eligible",
        employmentAllowanceEligibility: "ineligible-single-director",
        employmentAllowanceRemainingPence: 0,
        otherEmployeeEmployerNiPence: 0,
        baselinePersonalIncomeFactIds: [],
        existingPensionInputPence: 0,
        pensionCarryForwardAvailablePence: 0,
        moneyPurchaseAnnualAllowanceApplies: false,
      }],
      laterExtraction: {
        taxYear: CONSULTANCY_TAX_YEAR,
        baselinePersonalIncomeFactIds: [],
      },
    }],
    goals: [],
    administration: {
      setupHours: 0,
      hourlyValuePence: 0,
      incorporationFeePence: ukLimitedCompanyRuleSet.administration.incorporationOnlineFeePence,
    },
    unsupportedComplexities: [],
  };
}

export function evaluateConsultancyComparison(
  value: ConsultancyComparison,
  jurisdiction: Jurisdiction,
  salariedPension: number,
) {
  const comparison = ConsultancyComparisonSchema.parse(value);
  const weeksOff = comparison.contractorWeeksOff ?? comparison.salariedWeeksOff;
  const billableDays = Math.round((52 - weeksOff) * comparison.workingDaysPerWeek * 100) / 100;
  const revenuePence = toPence(new Decimal(billableDays).times(comparison.dayRate));
  const pensionPence = toPence(comparison.companyPension ?? salariedPension);
  const evaluate = (dividendPence: number) => evaluateLimitedCompanyScenario(
    companyInput(comparison, jurisdiction, revenuePence, pensionPence, dividendPence),
  ).strategies[0];
  const beforeDividend = evaluate(0);
  const dividendsAvailable = beforeDividend?.periods[0]?.profit.distributableProfitBeforeDividendPence ?? 0;
  const result = dividendsAvailable > 0 ? evaluate(dividendsAvailable) : beforeDividend;
  return {
    billableDays,
    weeksOff,
    revenuePence,
    companyPensionPence: pensionPence,
    report: result?.periods[0],
    issues: result?.issues ?? [],
    available: result?.feasible ?? false,
  };
}

export type ConsultancyWorkPattern = {
  annualPension: number;
  annualCosts: number;
  workingDaysPerWeek: number;
  daysOff: number;
  jurisdiction: Jurisdiction;
};

function consultancyTerms({ annualPension, annualCosts, workingDaysPerWeek, daysOff }: ConsultancyWorkPattern) {
  return ConsultancyComparisonSchema.safeParse({
    salariedRole: "current",
    salariedWeeksOff: daysOff / workingDaysPerWeek,
    workingDaysPerWeek,
    dayRate: 1,
    annualCosts,
    directorSalary: DEFAULT_DIRECTOR_SALARY,
    companyPension: annualPension,
  });
}

export function estimateConsultancyBreakEven({
  annualTakeHome,
  ...pattern
}: ConsultancyWorkPattern & { annualTakeHome: number }) {
  const { workingDaysPerWeek, daysOff, jurisdiction, annualPension } = pattern;
  const terms = consultancyTerms(pattern);
  if (!terms.success || !Number.isSafeInteger(toPence(annualTakeHome)) || annualTakeHome <= 0) {
    return { kind: "invalid" } as const;
  }
  if (52 * workingDaysPerWeek - daysOff < 0.005) {
    return { kind: "no-billable-days" } as const;
  }

  const targetPence = toPence(annualTakeHome);
  const atRate = (dayRate: number) =>
    evaluateConsultancyComparison({ ...terms.data, dayRate }, jurisdiction, annualPension);
  const coversTakeHome = (result: ReturnType<typeof atRate>) =>
    (result.report?.household.spendableCashPence ?? 0) >= targetPence &&
    !result.issues.some(({ code }) =>
      code === "insufficient-company-cash" || code === "unsupported-company-loss-relief",
    );

  // Bracket the target before searching whole-pound quotes. A high probe can exceed
  // the pension allowance even when the lowest quote that meets the target is feasible.
  let low = 0;
  let high = 128;
  let estimate = atRate(high);
  while (!coversTakeHome(estimate) && high < MAX_CONSULTANCY_DAY_RATE) {
    low = high;
    high = Math.min(high * 2, MAX_CONSULTANCY_DAY_RATE);
    estimate = atRate(high);
  }
  if (!coversTakeHome(estimate)) return { kind: "unreachable" } as const;

  while (low + 1 < high) {
    const midpoint = Math.floor((low + high) / 2);
    const result = atRate(midpoint);
    if (coversTakeHome(result)) {
      high = midpoint;
      estimate = result;
    } else {
      low = midpoint;
    }
  }

  if (!estimate.available || estimate.report == null) {
    return { kind: "unsupported", issues: estimate.issues } as const;
  }
  return {
    kind: "estimate",
    dayRate: high,
    billableDays: estimate.billableDays,
    annualTakeHomePence: estimate.report.household.spendableCashPence,
  } as const;
}

export type ConsultancySalaryPayroll = SalaryPayroll;

function salaryTakeHomeCalculator(jurisdiction: Jurisdiction, payroll: ConsultancySalaryPayroll) {
  return createMonthlySalaryTakeHomeCalculator(CONSULTANCY_YEAR_START, jurisdiction, payroll);
}

export function estimateConsultancySalariedTakeHome(
  grossSalary: number,
  jurisdiction: Jurisdiction,
  payroll: ConsultancySalaryPayroll,
) {
  const takeHome = salaryTakeHomeCalculator(jurisdiction, payroll)?.(grossSalary);
  return takeHome == null ? null : takeHome / 100;
}

export function estimateConsultancySalaryCurve(
  pattern: ConsultancyWorkPattern,
  dayRates: readonly number[],
  suppliedPayroll?: ConsultancySalaryPayroll,
) {
  const payroll: ConsultancySalaryPayroll = suppliedPayroll ?? {
    annualEmployeePension: 0,
    annualEmployerPension: pattern.annualPension,
    pensionMethod: "salary-sacrifice",
  };
  const terms = consultancyTerms(pattern);
  if (!terms.success || 52 * pattern.workingDaysPerWeek - pattern.daysOff < 0.005) return [];
  const netAtSalary = salaryTakeHomeCalculator(pattern.jurisdiction, payroll);
  return dayRates.map((dayRate) => {
    const comparison = ConsultancyComparisonSchema.safeParse({ ...terms.data, dayRate });
    if (!comparison.success) return { dayRate, grossSalary: null, annualTakeHome: null };
    const result = evaluateConsultancyComparison(comparison.data, pattern.jurisdiction, pattern.annualPension);
    const takeHome = result.available ? result.report?.household.spendableCashPence : undefined;
    return {
      dayRate,
      grossSalary: takeHome == null || netAtSalary == null
        ? null : grossSalaryAtTakeHome(takeHome, netAtSalary, payroll.annualEmployeePension),
      annualTakeHome: takeHome == null ? null : takeHome / 100,
    };
  });
}
