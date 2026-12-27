import {
  addDays,
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import {
  calculateHistoricalSalary,
  type HistoricalSalaryResult,
} from "finance-tax-rules/historical-salary";
import {
  calculateWorkplacePension,
  type WorkplacePensionEmployeeContribution,
  type WorkplacePensionEmployerPolicy,
} from "finance-tax-rules/workplace-pension";
import type { JobMoveScenario } from "personal-finance-contracts/job-move-scenarios";
import { accountLiquidity, isLiability } from "./account";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import {
  type CoastFiInputs,
  calculateCoastFi,
  retirementFundsNeeded,
} from "./coastFi";
import type { Currency } from "./currency";
import type { EmergencyFundAnalysis } from "./emergencyFund";
import { baselineCashFlows } from "./futureCashFlow";
import {
  FI_PROJECTION_MAX_YEARS,
  financialIndependenceAccountIds,
  projectedFiCapital,
} from "./portfolioReconciliation";
import { convertMoneyAtDate } from "./portfolioValuation";
import {
  monthlyScale,
  type RecurringFlow,
  recurringFlowReceivedMoney,
} from "./recurringFlow";
import {
  buildRunwayScenarioProjection,
  convertedCommitments,
  type RunwayScenarioPoint,
  type SpendingDrawdown,
} from "./runwayForecast";

export * from "personal-finance-contracts/job-move-scenarios";

const employeeTaxTreatment = {
  salarySacrifice: "salary-sacrifice",
  netPay: "net-pay",
  reliefAtSource: "relief-at-source",
} as const;

export type JobMoveCompensation = {
  payroll?: { incomeTax: number; employeeNI: number };
  annualTakeHomePay: number;
  annualEmployeePensionContribution: number;
  annualContractualEmployerPensionContribution: number;
  annualEmployerPensionContribution: number;
  annualEmployerNationalInsuranceSaving: number;
  annualEmployerNationalInsuranceSavingContribution: number;
  annualProviderPensionTaxRelief: number;
  annualFurtherPensionTaxRelief: number;
  calculation:
    | {
        kind: "tax-derived";
        calculationVersion: string;
        ruleDatasetVersion: string;
        taxYear: string;
      }
    | { kind: "manual-override"; reasons: string[] }
    | { kind: "not-applicable" };
};

type JobMoveFiAssumptions = Pick<
  CoastFiInputs,
  | "expectedRealReturn"
  | "mortgageCashFlow"
  | "mortgagePaymentsInTodaysMoney"
  | "mortgageReserve"
  | "scheduledCashFlows"
> & { retirementDate?: string };

type JobMoveFiMilestones = {
  fullFiDate: string | null;
  coastFiDate: string | null;
  fundingGapDate: string | null;
};

export type JobMoveFiComparison = {
  currentPath: JobMoveFiMilestones;
  jobScenario: JobMoveFiMilestones;
  throughDate: string;
  retirementDate?: string;
};

export type JobMoveScenarioComparison = {
  scenarioId: string;
  scenarioLabel?: string;
  jobLoss?: boolean;
  /** Full paths for zooming independently of the summary horizon. */
  forecast?: Pick<JobMoveScenarioComparison, "timeline" | "milestones">;
  shortfallBorrowingRate?: number;
  mortgageFreeTarget?: number;
  warnings: string[];
  compensation: {
    baselineAnnualTakeHomePay: number | null;
    betweenRoles?: { annualNetPay: number; annualPension: number };
    baselineAnnualPensionContribution: number | null;
    scenarioAnnualTakeHomePay: number;
    scenarioAnnualEmployeePensionContribution: number;
    scenarioAnnualContractualEmployerPensionContribution: number;
    scenarioAnnualEmployerPensionContribution: number;
    scenarioAnnualEmployerNationalInsuranceSaving: number;
    scenarioAnnualEmployerNationalInsuranceSavingContribution: number;
    scenarioAnnualProviderPensionTaxRelief: number;
    scenarioAnnualFurtherPensionTaxRelief: number;
    currency: Currency;
  };
  calculation: JobMoveCompensation["calculation"];
  timeline: Array<{
    date: string;
    fiTarget?: number | null;
    baseline: {
      cashBalance: number;
      totalBalance: number;
      liquidBalance: number;
      accessibleRetirementCapital: number;
      fiCapital?: number;
      shortfallDebt?: number;
      pensionCapital: number;
      liquidMonths: number;
      totalMonths: number;
      emergencyFundBalance: number | null;
      emergencyFundMonths: number | null;
      spendingDrawdown: SpendingDrawdown;
    };
    scenario: {
      cashBalance: number;
      totalBalance: number;
      liquidBalance: number;
      accessibleRetirementCapital: number;
      fiCapital?: number;
      shortfallDebt?: number;
      pensionCapital: number;
      liquidMonths: number;
      totalMonths: number;
      emergencyFundBalance: number | null;
      emergencyFundMonths: number | null;
      spendingDrawdown: SpendingDrawdown;
    };
  }>;
  milestones: Array<{
    date: string;
    kind:
      | "income-stops"
      | "new-role-starts"
      | "cash-exhausted"
      | "liquid-assets-exhausted"
      | "unfunded-gap"
      | "fi-target-lost"
      | "fi-target-reached";
    label: string;
    detail: string;
  }>;
  financialIndependenceTarget: number | null;
  fiComparison?: JobMoveFiComparison;
  financialIndependenceDates: {
    baseline: string | null;
    scenario: string | null;
  };
};

type BaselineCompensation = {
  annualTakeHomeIncome: number;
  annualEmployeePensionContribution: number;
  annualEmployerPensionContribution: number;
} | null;

type CompensationTotals = {
  annualTakeHomePay: number;
  annualEmployeePensionContribution: number;
  annualEmployerPensionContribution: number;
};

function taxYearForDate(date: string): string {
  const year = Number(date.slice(0, 4));
  const startYear = date.slice(5) < "04-06" ? year - 1 : year;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

export function taxJurisdiction(value: string) {
  const normalised = value.trim().toLowerCase().replaceAll("&", "and");
  if (normalised === "scotland") return "scotland" as const;
  if (normalised === "wales") return "wales" as const;
  if (
    normalised === "england" ||
    normalised === "northern ireland" ||
    normalised === "england and wales" ||
    normalised === "england and northern ireland"
  ) {
    return "england-and-northern-ireland" as const;
  }
  return null;
}

function reviewedTaxResult(
  scenario: JobMoveScenario,
  annualEmployeePensionContribution: number,
  salarySacrificeByPeriodPence: number[],
  annualContractualEmployerPensionContribution: number,
  annualEmployeePensionCashDeduction: number,
  annualProviderPensionTaxRelief: number,
): { result: HistoricalSalaryResult | null; reasons: string[] } {
  const reasons: string[] = [];
  if (scenario.currency !== "GBP") {
    reasons.push("Reviewed salary tax calculations currently require GBP.");
  }
  if (scenario.payFrequency === "irregular") {
    reasons.push(
      "Reviewed National Insurance needs a regular earnings period.",
    );
  }
  const jurisdiction = taxJurisdiction(scenario.jurisdiction);
  if (jurisdiction == null) {
    reasons.push(
      "The jurisdiction is not covered by the reviewed UK salary rules.",
    );
  }
  if (reasons.length > 0 || jurisdiction == null) {
    return { result: null, reasons };
  }
  const effectiveDate = scenario.roleStartDate ?? scenario.transitionDate;
  const grossPay = scenario.baseGrossPay + scenario.variableGrossPay;
  const hasPension =
    annualEmployeePensionContribution +
      annualContractualEmployerPensionContribution +
      (scenario.annualEmployerNationalInsuranceSaving ?? 0) +
      (scenario.annualEmployerNationalInsuranceSavingContribution ?? 0) >
    0;
  const employeePensionPence = Math.round(
    annualEmployeePensionContribution * 100,
  );
  const result = calculateHistoricalSalary({
    effectiveDate,
    taxYear: taxYearForDate(effectiveDate),
    jurisdiction,
    contractualGrossPayPence: Math.round(grossPay * 100),
    otherTaxableIncomePence: 0,
    otherDeductionsPence: 0,
    nationalInsuranceCategory: "A",
    isCompanyDirector: false,
    nationalInsurancePeriods: jobMoveNationalInsurancePeriods(
      scenario,
      salarySacrificeByPeriodPence,
    ),
    pension: hasPension
      ? {
          method: employeeTaxTreatment[scenario.employeePensionMethod],
          employeeGrossContributionPence: employeePensionPence,
          employeeCashDeductionPence: Math.round(
            annualEmployeePensionCashDeduction * 100,
          ),
          salarySacrificePence:
            scenario.employeePensionMethod === "salarySacrifice"
              ? employeePensionPence
              : 0,
          employerContributionPence: Math.round(
            annualContractualEmployerPensionContribution * 100,
          ),
          providerTaxReliefPence: Math.round(
            annualProviderPensionTaxRelief * 100,
          ),
          employerNationalInsuranceSavingPence: Math.round(
            (scenario.annualEmployerNationalInsuranceSaving ?? 0) * 100,
          ),
          employerNationalInsuranceSavingContributionPence: Math.round(
            (scenario.annualEmployerNationalInsuranceSavingContribution ?? 0) *
              100,
          ),
        }
      : null,
    assumptions: [
      { id: "job-move-scenario", value: scenario.id },
      {
        id: "variable-gross-pay-pence",
        value: Math.round(scenario.variableGrossPay * 100),
      },
      { id: "national-insurance-category", value: "A" },
      { id: "company-director", value: false },
      { id: "other-taxable-income-pence", value: 0 },
      { id: "other-deductions-pence", value: 0 },
    ],
  });
  return {
    result,
    reasons: result.available ? [] : result.reasons.map(({ detail }) => detail),
  };
}

const contributionBasis = {
  grossPay: "gross-pay",
  qualifyingEarnings: "qualifying-earnings",
  pensionablePay: "pensionable-pay",
} as const;

const pensionPayPeriod = {
  weekly: "weekly",
  fortnightly: "fortnightly",
  fourWeekly: "four-weekly",
  monthly: "monthly",
  quarterly: "quarterly",
  annual: "annual",
  irregular: "annual",
} as const;

const nationalInsurancePeriodCount = {
  weekly: 52,
  fortnightly: 26,
  fourWeekly: 13,
  monthly: 12,
  quarterly: 4,
  annual: 1,
  irregular: null,
} as const;

function distributedAmounts(total: number, periods: number): number[] {
  const base = Math.floor(total / periods);
  const remainder = total - base * periods;
  return Array.from(
    { length: periods },
    (_, index) => base + (index < remainder ? 1 : 0),
  );
}

function jobMoveNationalInsurancePeriods(
  scenario: JobMoveScenario,
  salarySacrificeByPeriodPence: number[],
) {
  const periods = nationalInsurancePeriodCount[scenario.payFrequency];
  if (periods == null) return undefined;
  const variablePay = Math.round(scenario.variableGrossPay * 100);
  const basePay =
    scenario.variablePayPensionTreatment === "singlePayment"
      ? distributedAmounts(Math.round(scenario.baseGrossPay * 100), periods)
      : distributedAmounts(
          Math.round((scenario.baseGrossPay + scenario.variableGrossPay) * 100),
          periods,
        );
  if (scenario.variablePayPensionTreatment === "singlePayment") {
    basePay[0] = (basePay[0] ?? 0) + variablePay;
  }
  const sacrifice =
    scenario.employeePensionMethod === "salarySacrifice"
      ? salarySacrificeByPeriodPence
      : basePay.map(() => 0);
  return {
    payPeriod: pensionPayPeriod[scenario.payFrequency],
    postSacrificeEarningsPence: basePay.map((amount, index) =>
      Math.max(0, amount - (sacrifice[index] ?? 0)),
    ),
  };
}

function jobMoveEmployeeContribution(
  scenario: JobMoveScenario,
): WorkplacePensionEmployeeContribution {
  if (scenario.annualEmployeePensionOverride != null) {
    return {
      kind: "explicit-amount",
      taxTreatment: employeeTaxTreatment[scenario.employeePensionMethod],
      grossAmountPence: Math.round(
        scenario.annualEmployeePensionOverride * 100,
      ),
    };
  }
  if (scenario.employeePensionRate === 0) return { kind: "none" };
  if (scenario.employeePensionBasis == null) return { kind: "unknown" };
  return {
    kind: "percentage",
    taxTreatment: employeeTaxTreatment[scenario.employeePensionMethod],
    basis: contributionBasis[scenario.employeePensionBasis],
    rateBasisPoints: Math.round(scenario.employeePensionRate * 10_000),
  };
}

function jobMoveEmployerPolicy(
  scenario: JobMoveScenario,
): WorkplacePensionEmployerPolicy {
  if (scenario.annualEmployerPensionOverride != null) {
    return {
      kind: "explicit-amount",
      amountPence: Math.round(scenario.annualEmployerPensionOverride * 100),
    };
  }
  if (scenario.employerPensionPolicy != null) {
    return scenario.employerPensionPolicy;
  }
  if (scenario.employerPensionRate === 0) return { kind: "none" };
  if (scenario.employerPensionBasis == null) return { kind: "unknown" };
  return {
    kind: "flat-rate",
    basis: contributionBasis[scenario.employerPensionBasis],
    rateBasisPoints: Math.round(scenario.employerPensionRate * 10_000),
    schemeMinimumRateBasisPoints: 0,
  };
}

function usesQualifyingEarnings(
  employee: WorkplacePensionEmployeeContribution,
  employer: WorkplacePensionEmployerPolicy,
): boolean {
  return (
    (employee.kind === "percentage" &&
      employee.basis === "qualifying-earnings") ||
    ((employer.kind === "flat-rate" || employer.kind === "matching") &&
      employer.basis === "qualifying-earnings")
  );
}

function calculateJobMovePension(scenario: JobMoveScenario) {
  const employee = jobMoveEmployeeContribution(scenario);
  const employer = jobMoveEmployerPolicy(scenario);
  const qualifyingEarnings = usesQualifyingEarnings(employee, employer);
  if (qualifyingEarnings && scenario.payFrequency === "irregular") {
    throw new Error(
      "Qualifying earnings need a regular pay reference period or explicit pension amount overrides.",
    );
  }
  if (
    qualifyingEarnings &&
    scenario.variableGrossPay > 0 &&
    scenario.variablePayPensionTreatment == null
  ) {
    throw new Error(
      "Choose whether variable pay is one payment or spread across pay periods before calculating qualifying earnings.",
    );
  }
  const grossPay = scenario.baseGrossPay + scenario.variableGrossPay;
  const result = calculateWorkplacePension({
    effectiveDate: scenario.roleStartDate ?? scenario.transitionDate,
    payPeriod: pensionPayPeriod[scenario.payFrequency],
    annualGrossPayPence: Math.round(grossPay * 100),
    annualQualifyingEarningsPayPence: Math.round(grossPay * 100),
    qualifyingEarningsVariablePaymentsPence:
      scenario.variablePayPensionTreatment === "singlePayment"
        ? [Math.round(scenario.variableGrossPay * 100)]
        : [],
    annualPensionablePayPence:
      scenario.annualPensionablePay == null
        ? undefined
        : Math.round(scenario.annualPensionablePay * 100),
    employee,
    employer,
  });
  if (!result.available) {
    throw new Error(result.reasons.map(({ detail }) => detail).join(" "));
  }
  return result;
}

export function calculateJobMoveCompensation(
  scenario: JobMoveScenario,
): JobMoveCompensation {
  if (scenario.employmentStatus === "unemployed") {
    return {
      annualTakeHomePay: 0,
      annualEmployeePensionContribution: 0,
      annualContractualEmployerPensionContribution: 0,
      annualEmployerPensionContribution: 0,
      annualEmployerNationalInsuranceSaving: 0,
      annualEmployerNationalInsuranceSavingContribution: 0,
      annualProviderPensionTaxRelief: 0,
      annualFurtherPensionTaxRelief: 0,
      calculation: { kind: "not-applicable" },
    };
  }
  const pension = calculateJobMovePension(scenario);
  const annualEmployeePensionContribution =
    pension.employeeGrossContributionPence / 100;
  const annualContractualEmployerPensionContribution =
    pension.employerContributionPence / 100;
  const annualEmployerNationalInsuranceSaving =
    scenario.annualEmployerNationalInsuranceSaving ?? 0;
  const annualEmployerNationalInsuranceSavingContribution =
    scenario.annualEmployerNationalInsuranceSavingContribution ?? 0;
  const annualEmployerPensionContribution =
    annualContractualEmployerPensionContribution +
    annualEmployerNationalInsuranceSavingContribution;
  const annualEmployeePensionCashDeduction =
    pension.employeeCashDeductionPence / 100;
  const annualProviderPensionTaxRelief = pension.providerTaxReliefPence / 100;
  const { result, reasons } = reviewedTaxResult(
    scenario,
    annualEmployeePensionContribution,
    pension.salarySacrificeByPeriodPence,
    annualContractualEmployerPensionContribution,
    annualEmployeePensionCashDeduction,
    annualProviderPensionTaxRelief,
  );
  if (result?.available) {
    return {
      payroll: {
        incomeTax: result.components.incomeTaxPence / 100,
        employeeNI: result.components.employeeNationalInsurancePence / 100,
      },
      annualTakeHomePay: result.components.takeHomePayPence / 100,
      annualEmployeePensionContribution:
        result.components.employeePensionContributionPence / 100,
      annualContractualEmployerPensionContribution:
        result.components.employerPensionContributionPence / 100,
      annualEmployerPensionContribution:
        result.components.totalEmployerPensionContributionPence / 100,
      annualEmployerNationalInsuranceSaving:
        result.components.employerNationalInsuranceSavingPence / 100,
      annualEmployerNationalInsuranceSavingContribution:
        result.components.employerNationalInsuranceSavingContributionPence /
        100,
      annualProviderPensionTaxRelief:
        result.components.providerTaxReliefPence / 100,
      annualFurtherPensionTaxRelief:
        result.components.furtherPensionTaxReliefPence / 100,
      calculation: {
        kind: "tax-derived",
        calculationVersion: result.lineage.calculationVersion,
        ruleDatasetVersion: result.lineage.ruleDatasetVersion,
        taxYear: result.lineage.taxYear,
      },
    };
  }
  if (scenario.annualTakeHomeOverride == null) {
    throw new Error(
      `Enter an annual take-home override. ${reasons.join(" ")}`.trim(),
    );
  }
  return {
    annualTakeHomePay: scenario.annualTakeHomeOverride,
    annualEmployeePensionContribution,
    annualContractualEmployerPensionContribution,
    annualEmployerPensionContribution,
    annualEmployerNationalInsuranceSaving,
    annualEmployerNationalInsuranceSavingContribution,
    annualProviderPensionTaxRelief,
    annualFurtherPensionTaxRelief: 0,
    calculation: { kind: "manual-override", reasons },
  };
}

function dayBefore(date: string): string {
  return format(addDays(parseISO(date), -1), "yyyy-MM-dd");
}

// Estimated pay has no editable ID to select in a saved job change.
export function replacedPayIds(
  repository: AssetTrackerRepository,
  scenario: JobMoveScenario,
) {
  const memberId =
    scenario.householdMemberId ?? repository.household?.members[0]?.id;
  const replaced = new Set(scenario.replacedRecurringFlowIds);
  for (const flow of repository.recurringFlows) {
    if (
      flow.projection?.kind === "payroll" &&
      flow.projection.memberId === memberId
    )
      replaced.add(flow.id);
  }
  return replaced;
}

function withoutReplacedFlows(
  repository: AssetTrackerRepository,
  scenario: JobMoveScenario,
): RecurringFlow[] {
  const replaced = replacedPayIds(repository, scenario);
  return repository.recurringFlows.flatMap((flow) => {
    if (!replaced.has(flow.id)) return [flow];
    if (flow.startDate >= scenario.transitionDate) return [];
    const endDate = dayBefore(scenario.transitionDate);
    return [
      {
        ...flow,
        endDate:
          flow.endDate == null || flow.endDate > endDate
            ? endDate
            : flow.endDate,
      },
    ];
  });
}

function scenarioFlows(
  repository: AssetTrackerRepository,
  scenario: JobMoveScenario,
  compensation: JobMoveCompensation,
  valuationDate: string,
): { flows: RecurringFlow[] | null; warnings: string[] } {
  const flows = withoutReplacedFlows(repository, scenario);
  if (scenario.employmentStatus === "unemployed")
    return { flows, warnings: [] };
  if (
    !scenario.destinationAccountId ||
    !repository.accounts.has(scenario.destinationAccountId) ||
    repository.accounts.get(scenario.destinationAccountId)?.closedAt != null
  )
    return {
      flows: null,
      warnings: ["Select a destination account for the new role’s pay."],
    };
  const startDate = scenario.roleStartDate ?? scenario.transitionDate;
  const convertAnnual = (amount: number) =>
    convertMoneyAtDate(
      repository,
      { amount, currency: scenario.currency },
      valuationDate,
    );
  const gross = convertAnnual(
    scenario.baseGrossPay + scenario.variableGrossPay,
  );
  const takeHome = convertAnnual(compensation.annualTakeHomePay);
  const employeePension = convertAnnual(
    compensation.annualEmployeePensionContribution,
  );
  const employerPension = convertAnnual(
    compensation.annualEmployerPensionContribution,
  );
  if (
    gross == null ||
    takeHome == null ||
    employeePension == null ||
    employerPension == null
  ) {
    return {
      flows: null,
      warnings: [
        `The ${scenario.currency} offer could not be converted to ${repository.settings.baseCurrency} from accepted exchange-rate observations.`,
      ],
    };
  }
  const additions: RecurringFlow[] = [
    {
      id: `job-move:${scenario.id}:take-home`,
      name: `${scenario.name} take-home pay`,
      toAccountId: scenario.destinationAccountId,
      amount: takeHome / 12,
      grossAmount: gross / 12,
      currency: repository.settings.baseCurrency,
      compensationKind: "takeHomeIncome",
      frequency: "monthly",
      startDate,
    },
  ];
  if (scenario.pensionAccountId != null && employeePension > 0) {
    additions.push({
      id: `job-move:${scenario.id}:employee-pension`,
      name: `${scenario.name} employee pension`,
      toAccountId: scenario.pensionAccountId,
      amount: employeePension / 12,
      currency: repository.settings.baseCurrency,
      compensationKind: "employeePension",
      frequency: "monthly",
      startDate,
    });
  }
  if (scenario.pensionAccountId != null && employerPension > 0) {
    additions.push({
      id: `job-move:${scenario.id}:employer-pension`,
      name: `${scenario.name} employer pension`,
      toAccountId: scenario.pensionAccountId,
      amount: employerPension / 12,
      currency: repository.settings.baseCurrency,
      compensationKind: "employerPension",
      frequency: "monthly",
      startDate,
    });
  }
  return { flows: [...flows, ...additions], warnings: [] };
}

function replacedCompensation(
  repository: AssetTrackerRepository,
  scenario: JobMoveScenario,
  asOfDate: string,
): CompensationTotals | null {
  const replaced = replacedPayIds(repository, scenario);
  const totals: CompensationTotals = {
    annualTakeHomePay: 0,
    annualEmployeePensionContribution: 0,
    annualEmployerPensionContribution: 0,
  };
  for (const flow of repository.recurringFlows) {
    if (
      !replaced.has(flow.id) ||
      flow.compensationKind == null ||
      flow.startDate > asOfDate ||
      (flow.endDate != null && flow.endDate < asOfDate)
    ) {
      continue;
    }
    const money = recurringFlowReceivedMoney(flow);
    if (money == null) continue;
    const baseAmount = convertMoneyAtDate(repository, money, asOfDate);
    if (baseAmount == null) return null;
    const annualAmount = baseAmount * monthlyScale(flow) * 12;
    switch (flow.compensationKind) {
      case "takeHomeIncome":
      case "sideIncome":
        totals.annualTakeHomePay += annualAmount;
        break;
      case "employeePension":
        totals.annualEmployeePensionContribution += annualAmount;
        break;
      case "employerPension":
        totals.annualEmployerPensionContribution += annualAmount;
        break;
    }
  }
  return totals;
}

function goalDate(
  points: readonly RunwayScenarioPoint[],
  targetAt: (date: string) => number | null,
  ids: readonly string[],
): string | null {
  if (points.some((p) => p.monthlyBreakdown.spendingDrawdown.unfunded >= 0.005))
    return null;
  const lastBelowTarget = points.findLastIndex((point) => {
    const target = targetAt(point.date);
    return (
      target == null || target <= 0 || projectedFiCapital(point, ids) < target
    );
  });
  return points[lastBelowTarget + 1]?.date ?? null;
}

function emergencyFundAtPoint(
  accountBalances: Readonly<Record<string, number>>,
  analysis: EmergencyFundAnalysis | null,
) {
  if (analysis == null) return { balance: null, months: null };
  const balance = analysis.sources.reduce((total, source) => {
    if (!source.included) return total;
    const accountBalance = Math.max(accountBalances[source.accountId] ?? 0, 0);
    return (
      total +
      Math.max(
        accountBalance * (1 - source.policy.capitalRiskRate) -
          source.policy.withdrawalFee,
        0,
      )
    );
  }, 0);
  return {
    balance,
    months:
      analysis.monthlyEssentialNeed <= 0
        ? null
        : balance / analysis.monthlyEssentialNeed,
  };
}

function capitalAtPoint(
  repository: AssetTrackerRepository,
  point: RunwayScenarioPoint,
) {
  let pensionCapital = 0;
  for (const account of repository.accounts.values()) {
    if (account.taxWrapper === "pension" && !isLiability(account.assetType)) {
      pensionCapital += Math.max(point.accountBalances[account.id] ?? 0, 0);
    }
  }
  return { accessibleRetirementCapital: point.liquidBalance, pensionCapital };
}

function pathRepositories(
  repository: AssetTrackerRepository,
  scenario: JobMoveScenario,
) {
  const includedIds = new Set(scenario.includedFutureCashFlowIds ?? []);
  const shared = baselineCashFlows(repository.futureCashFlows, [
    ...repository.jobMoveScenarios,
    scenario,
  ]);
  const included = repository.futureCashFlows.filter((record) =>
    includedIds.has(record.id),
  );
  return {
    baseline: { ...repository, futureCashFlows: shared },
    scenario: {
      ...repository,
      futureCashFlows: [...shared, ...included],
    },
  };
}

function selectedDecisionIds(
  repository: AssetTrackerRepository,
  pathIds: readonly string[] = [],
) {
  const selectedForPath = new Set(pathIds);
  return repository.futureCashFlows.flatMap((record) =>
    record.kind === "decision" &&
    (record.status === "selected" || selectedForPath.has(record.id))
      ? [record.id]
      : [],
  );
}

function firstExhaustion(
  points: readonly RunwayScenarioPoint[],
  afterDate: string,
  balance: (point: RunwayScenarioPoint) => number,
) {
  return points.find((point, index) => {
    const previous = points[index - 1];
    return (
      point.date >= afterDate &&
      balance(point) <= 0.5 &&
      previous != null &&
      balance(previous) > 0.5
    );
  });
}

function largestLiquidAccount(
  repository: AssetTrackerRepository,
  point: RunwayScenarioPoint,
) {
  return Array.from(repository.accounts.values())
    .filter(
      (account) =>
        account.closedAt == null &&
        !isLiability(account.assetType) &&
        accountLiquidity(account) === "liquid" &&
        (point.accountBalances[account.id] ?? 0) > 0,
    )
    .toSorted(
      (left, right) =>
        (point.accountBalances[right.id] ?? 0) -
        (point.accountBalances[left.id] ?? 0),
    )[0];
}

function forecastMilestones(
  repository: AssetTrackerRepository,
  scenario: JobMoveScenario,
  points: readonly RunwayScenarioPoint[],
  fiTargetAt: (date: string) => number | null,
  fiAccountIds: readonly string[],
): JobMoveScenarioComparison["milestones"] {
  const firstDate = points[0]?.date;
  const lastDate = points.at(-1)?.date;
  const withinForecast = (date: string) =>
    firstDate != null &&
    lastDate != null &&
    date >= firstDate &&
    date <= lastDate;
  const milestones: JobMoveScenarioComparison["milestones"] = [];
  if (withinForecast(scenario.transitionDate)) {
    milestones.push({
      date: scenario.transitionDate,
      kind: "income-stops",
      label: "Current pay stops",
      detail: "Selected pay and pension flows stop from this date.",
    });
  }
  if (
    scenario.roleStartDate != null &&
    withinForecast(scenario.roleStartDate)
  ) {
    milestones.push({
      date: scenario.roleStartDate,
      kind: "new-role-starts",
      label: "New role starts",
      detail: "The prospective role starts contributing pay and pensions.",
    });
  }
  const cashExhausted = firstExhaustion(
    points,
    scenario.transitionDate,
    ({ cashBalance }) => cashBalance,
  );
  if (cashExhausted != null) {
    const next = largestLiquidAccount(repository, cashExhausted);
    milestones.push({
      date: cashExhausted.date,
      kind: "cash-exhausted",
      label: "Cash exhausted",
      detail:
        next == null
          ? "The forecast has no cash left and needs other liquid assets."
          : `The forecast starts drawing on ${next.name}.`,
    });
  }
  const liquidExhausted = firstExhaustion(
    points,
    scenario.transitionDate,
    ({ liquidBalance }) => liquidBalance,
  );
  if (liquidExhausted != null) {
    milestones.push({
      date: liquidExhausted.date,
      kind: "liquid-assets-exhausted",
      label: "Liquid assets exhausted",
      detail:
        "Only assets available under their access rules can still cover spending.",
    });
  }
  const unfunded = points.find(
    (point) =>
      point.date >= scenario.transitionDate &&
      point.monthlyBreakdown.spendingDrawdown.unfunded >= 0.005,
  );
  if (unfunded != null) {
    milestones.push({
      date: unfunded.date,
      kind: "unfunded-gap",
      label: "Borrowing needed",
      detail:
        "Accessible funds no longer cover spending. The forecast deducts the gap as debt.",
    });
  }
  const atTarget = (point: RunwayScenarioPoint) =>
    (point.shortfallDebt ?? 0) < 0.005 &&
    projectedFiCapital(point, fiAccountIds) >=
      (fiTargetAt(point.date) ?? Infinity);
  const lost = points.find((point, index) => {
    const previous = points[index - 1];
    return (
      point.date >= scenario.transitionDate &&
      !atTarget(point) &&
      previous != null &&
      atTarget(previous)
    );
  });
  const reached = points.find((point, index) => {
    const previous = points[index - 1];
    return (
      point.date >= scenario.transitionDate &&
      atTarget(point) &&
      previous != null &&
      !atTarget(previous)
    );
  });
  if (lost != null) {
    milestones.push({
      date: lost.date,
      kind: "fi-target-lost",
      label: "FI target lost",
      detail: "Projected financial assets fall below the FI target.",
    });
  }
  if (reached != null) {
    milestones.push({
      date: reached.date,
      kind: "fi-target-reached",
      label: "FI target reached",
      detail: "Projected financial assets reach the FI target.",
    });
  }
  return milestones.toSorted((left, right) =>
    left.date.localeCompare(right.date),
  );
}

export const DEFAULT_SHORTFALL_BORROWING_RATE = 0.07;

export type CompareJobMoveScenarioInput = {
  shortfallBorrowingRate?: number;
  repository: AssetTrackerRepository;
  scenario: JobMoveScenario;
  horizonMonths: number;
  startDate: string;
  annualExpenditure: number | null;
  annualCurrentExpenditure: number | null;
  financialIndependenceTarget: number | null;
  fiPlanning?: JobMoveFiAssumptions;
  compensationDate?: string;
  baselineCompensation: BaselineCompensation;
  emergencyFundAnalysis: EmergencyFundAnalysis | null;
};

function comparisonWindow(input: CompareJobMoveScenarioInput) {
  const startDate =
    input.scenario.transitionDate > input.startDate
      ? input.scenario.transitionDate
      : input.startDate;
  const wholeMonths = Math.max(
    differenceInCalendarMonths(parseISO(startDate), parseISO(input.startDate)),
    0,
  );
  const boundary = format(
    addMonths(parseISO(input.startDate), wholeMonths),
    "yyyy-MM-dd",
  );
  const leadInMonths = boundary < startDate ? wholeMonths + 1 : wholeMonths;
  return {
    startDate,
    leadInMonths,
    projectionMonths: leadInMonths + input.horizonMonths,
  };
}

export const JOB_FORECAST_DEFAULT_MONTHS = 30 * 12;
const JOB_LOSS_SEARCH_MONTHS = 60 * 12;

function fiPlanningProjectionMonths(
  input: CompareJobMoveScenarioInput,
  leadInMonths: number,
): number {
  if (!input.fiPlanning) return 0;
  const retirementDate = input.fiPlanning.retirementDate;
  const monthsToRetirement =
    retirementDate == null
      ? 0
      : differenceInCalendarMonths(
          parseISO(retirementDate),
          parseISO(input.startDate),
        ) + 1;
  return Math.min(
    FI_PROJECTION_MAX_YEARS * 12,
    Math.max(
      leadInMonths +
        (input.scenario.employmentStatus === "unemployed"
          ? JOB_LOSS_SEARCH_MONTHS
          : JOB_FORECAST_DEFAULT_MONTHS),
      Number.isFinite(monthsToRetirement) ? monthsToRetirement : 0,
    ),
  );
}

function jobMoveFiMilestones(
  points: readonly RunwayScenarioPoint[],
  ids: readonly string[],
  target: number,
  startDate: string,
  assumptions: JobMoveFiAssumptions,
  targetAt: (date: string) => number | null,
): JobMoveFiMilestones {
  const fundingGapDate =
    points.find(
      ({ monthlyBreakdown }) =>
        monthlyBreakdown.spendingDrawdown.unfunded >= 0.005,
    )?.date ?? null;
  const projection = points
    .filter(
      ({ date }) =>
        date >= startDate && (fundingGapDate == null || date < fundingGapDate),
    )
    .map((point) => ({
      date: point.date,
      projected: projectedFiCapital(point, ids),
      target: targetAt(point.date) ?? target,
    }));
  const first = projection[0];
  const lastBelow = projection.findLastIndex(
    (point) => point.projected < point.target,
  );
  const fullFiDate =
    fundingGapDate == null ? (projection[lastBelow + 1]?.date ?? null) : null;
  const retirementDate = assumptions.retirementDate;
  const coast =
    first && retirementDate
      ? calculateCoastFi(
          {
            ...assumptions,
            target,
            mortgagePaidThrough:
              first.date === points[0]?.date ? undefined : first.date,
            fiCapital: first.projected,
            projection,
          },
          first.date,
          retirementDate,
        )
      : null;
  return {
    fullFiDate,
    coastFiDate: coast?.projectedCoastDate ?? null,
    fundingGapDate,
  };
}

function compareJobMoveFi(
  input: CompareJobMoveScenarioInput,
  paths: {
    baseline: readonly RunwayScenarioPoint[];
    projected: readonly RunwayScenarioPoint[];
    baselineFlows: CoastFiInputs["scheduledCashFlows"];
    scenarioFlows: CoastFiInputs["scheduledCashFlows"];
    openingFiAccounts: readonly string[];
    scenarioFiAccounts: readonly string[];
    startDate: string;
    targetAt: (date: string) => number | null;
  },
): JobMoveFiComparison | undefined {
  const { fiPlanning, financialIndependenceTarget: target } = input;
  const {
    baseline,
    projected,
    openingFiAccounts,
    scenarioFiAccounts,
    startDate,
    targetAt,
  } = paths;
  const throughDate = baseline.at(-1)?.date;
  if (
    fiPlanning == null ||
    throughDate == null ||
    target == null ||
    target <= 0 ||
    projected.length === 0
  ) {
    return undefined;
  }
  return {
    currentPath: jobMoveFiMilestones(
      baseline,
      openingFiAccounts,
      target,
      startDate,
      { ...fiPlanning, scheduledCashFlows: paths.baselineFlows },
      targetAt,
    ),
    jobScenario: jobMoveFiMilestones(
      projected,
      scenarioFiAccounts,
      target,
      startDate,
      { ...fiPlanning, scheduledCashFlows: paths.scenarioFlows },
      targetAt,
    ),
    throughDate,
    retirementDate: fiPlanning.retirementDate,
  };
}

function comparisonTimeline(input: {
  baseline: readonly RunwayScenarioPoint[];
  projected: readonly RunwayScenarioPoint[];
  baselineRepository: AssetTrackerRepository;
  scenarioRepository: AssetTrackerRepository;
  comparisonStartDate: string;
  openingFiAccounts: readonly string[];
  scenarioFiAccounts: readonly string[];
  fiTargetAt: (date: string) => number | null;
  emergencyFundAnalysis: EmergencyFundAnalysis | null;
}): JobMoveScenarioComparison["timeline"] {
  return input.baseline.flatMap((baselinePoint, index) => {
    if (baselinePoint.date < input.comparisonStartDate) return [];
    const scenarioPoint = input.projected[index];
    if (scenarioPoint == null) return [];
    const baselineEmergencyFund = emergencyFundAtPoint(
      baselinePoint.accountBalances,
      input.emergencyFundAnalysis,
    );
    const scenarioEmergencyFund = emergencyFundAtPoint(
      scenarioPoint.accountBalances,
      input.emergencyFundAnalysis,
    );
    return [
      {
        date: baselinePoint.date,
        fiTarget: input.fiTargetAt(baselinePoint.date),
        baseline: {
          cashBalance: baselinePoint.cashBalance,
          totalBalance: baselinePoint.totalBalance,
          liquidBalance: baselinePoint.liquidBalance,
          ...capitalAtPoint(input.baselineRepository, baselinePoint),
          fiCapital: projectedFiCapital(baselinePoint, input.openingFiAccounts),
          shortfallDebt: baselinePoint.shortfallDebt,
          liquidMonths: baselinePoint.liquidMonths,
          totalMonths: baselinePoint.totalMonths,
          emergencyFundBalance: baselineEmergencyFund.balance,
          emergencyFundMonths: baselineEmergencyFund.months,
          spendingDrawdown: baselinePoint.monthlyBreakdown.spendingDrawdown,
        },
        scenario: {
          cashBalance: scenarioPoint.cashBalance,
          totalBalance: scenarioPoint.totalBalance,
          liquidBalance: scenarioPoint.liquidBalance,
          ...capitalAtPoint(input.scenarioRepository, scenarioPoint),
          fiCapital: projectedFiCapital(
            scenarioPoint,
            input.scenarioFiAccounts,
          ),
          shortfallDebt: scenarioPoint.shortfallDebt,
          liquidMonths: scenarioPoint.liquidMonths,
          totalMonths: scenarioPoint.totalMonths,
          emergencyFundBalance: scenarioEmergencyFund.balance,
          emergencyFundMonths: scenarioEmergencyFund.months,
          spendingDrawdown: scenarioPoint.monthlyBreakdown.spendingDrawdown,
        },
      },
    ];
  });
}

function explicitReplacedCompensation(
  input: CompareJobMoveScenarioInput,
): CompensationTotals | null {
  const role = input.scenario.currentRole;
  if (role == null) return null;
  const converted = [
    role.annualTakeHomePay,
    role.annualEmployeePensionContribution,
    role.annualEmployerPensionContribution,
  ].map((amount) =>
    convertMoneyAtDate(
      input.repository,
      { amount, currency: role.currency },
      input.compensationDate ?? input.startDate,
    ),
  );
  const [takeHome, employeePension, employerPension] = converted;
  if (takeHome == null || employeePension == null || employerPension == null) {
    return null;
  }
  return {
    annualTakeHomePay: takeHome,
    annualEmployeePensionContribution: employeePension,
    annualEmployerPensionContribution: employerPension,
  };
}

function comparisonCompensation(
  input: CompareJobMoveScenarioInput,
  next: JobMoveCompensation,
): {
  value: JobMoveScenarioComparison["compensation"];
  warnings: string[];
} {
  const explicit = explicitReplacedCompensation(input);
  const inferred = replacedCompensation(
    input.repository,
    input.scenario,
    input.compensationDate ?? input.startDate,
  );
  const replaced = input.scenario.currentRole == null ? inferred : explicit;
  const baselineTakeHome =
    input.baselineCompensation?.annualTakeHomeIncome ?? null;
  const baselineEmployeePension =
    input.baselineCompensation?.annualEmployeePensionContribution ?? null;
  const baselineEmployerPension =
    input.baselineCompensation?.annualEmployerPensionContribution ?? null;
  const replace = (baseline: number | null, prior: number, future: number) =>
    baseline == null || replaced == null
      ? future
      : Math.max(baseline - prior, 0) + future;
  const warnings: string[] = [];
  if (input.scenario.currentRole == null) {
    warnings.push(
      "Current-role facts are inherited from the existing forecast. Add an explicit current role before relying on this comparison for an employment-exit decision.",
    );
  } else if (explicit == null) {
    warnings.push(
      `The ${input.scenario.currentRole.currency} current role could not be converted to ${input.repository.settings.baseCurrency} from accepted exchange-rate observations.`,
    );
  }
  return {
    warnings,
    value: {
      baselineAnnualTakeHomePay: baselineTakeHome,
      baselineAnnualPensionContribution:
        baselineEmployeePension == null || baselineEmployerPension == null
          ? null
          : baselineEmployeePension + baselineEmployerPension,
      scenarioAnnualTakeHomePay: replace(
        baselineTakeHome,
        replaced?.annualTakeHomePay ?? 0,
        next.annualTakeHomePay,
      ),
      scenarioAnnualEmployeePensionContribution: replace(
        baselineEmployeePension,
        replaced?.annualEmployeePensionContribution ?? 0,
        next.annualEmployeePensionContribution,
      ),
      scenarioAnnualContractualEmployerPensionContribution:
        next.annualContractualEmployerPensionContribution,
      scenarioAnnualEmployerPensionContribution: replace(
        baselineEmployerPension,
        replaced?.annualEmployerPensionContribution ?? 0,
        next.annualEmployerPensionContribution,
      ),
      scenarioAnnualEmployerNationalInsuranceSaving:
        next.annualEmployerNationalInsuranceSaving,
      scenarioAnnualEmployerNationalInsuranceSavingContribution:
        next.annualEmployerNationalInsuranceSavingContribution,
      scenarioAnnualProviderPensionTaxRelief:
        next.annualProviderPensionTaxRelief,
      scenarioAnnualFurtherPensionTaxRelief: next.annualFurtherPensionTaxRelief,
      currency: input.repository.settings.baseCurrency,
    },
  };
}

export function compareJobMoveScenario(
  input: CompareJobMoveScenarioInput,
): JobMoveScenarioComparison {
  const compensation = calculateJobMoveCompensation(input.scenario);
  const repositories = pathRepositories(input.repository, input.scenario);
  const shortfallBorrowingRate =
    input.shortfallBorrowingRate ?? DEFAULT_SHORTFALL_BORROWING_RATE;
  const window = comparisonWindow(input);
  const projectionMonths = Math.max(
    window.projectionMonths,
    fiPlanningProjectionMonths(input, window.leadInMonths),
  );
  const baselineSelection = {
    decisionIds: selectedDecisionIds(repositories.baseline),
    amount: "expected",
    timing: "expected",
  } as const;
  const baseline = buildRunwayScenarioProjection({
    shortfallBorrowingRate,
    repository: repositories.baseline,
    annualExpenditure: input.annualExpenditure,
    annualCurrentExpenditure: input.annualCurrentExpenditure,
    startDate: input.startDate,
    months: projectionMonths,
    decisionSelection: baselineSelection,
  });
  const scenarioFlowResult = scenarioFlows(
    repositories.scenario,
    input.scenario,
    compensation,
    input.startDate,
  );
  const scenarioRepository = {
    ...repositories.scenario,
    recurringFlows: scenarioFlowResult.flows ?? [],
  };
  const scenarioSelection = {
    decisionIds: selectedDecisionIds(
      scenarioRepository,
      input.scenario.includedFutureCashFlowIds,
    ),
    amount: "expected",
    timing: "expected",
  } as const;
  const projected =
    scenarioFlowResult.flows == null
      ? []
      : buildRunwayScenarioProjection({
          shortfallBorrowingRate,
          repository: scenarioRepository,
          annualExpenditure: input.annualExpenditure,
          annualCurrentExpenditure: input.annualCurrentExpenditure,
          expenditureChange:
            input.scenario.annualSpendingOverride == null
              ? undefined
              : {
                  startDate: input.scenario.transitionDate,
                  annualExpenditure: input.scenario.annualSpendingOverride,
                  annualCurrentExpenditure:
                    input.scenario.annualSpendingOverride,
                },
          startDate: input.startDate,
          months: projectionMonths,
          decisionSelection: scenarioSelection,
        });
  const openingFiAccounts = financialIndependenceAccountIds(
    repositories.baseline,
    input.startDate,
  );
  const scenarioFiAccounts = Array.from(
    new Set([
      ...openingFiAccounts,
      ...financialIndependenceAccountIds(
        scenarioRepository,
        input.scenario.roleStartDate ?? window.startDate,
      ),
    ]),
  );
  const baselineWindow = baseline.slice(0, window.projectionMonths + 1);
  const scenarioWindow = projected.slice(0, window.projectionMonths + 1);
  const target = input.financialIndependenceTarget;
  const fiTargetAt = (date: string) => {
    if (target == null || input.fiPlanning == null) return target;
    const paidThrough = date > input.startDate ? date : undefined;
    return retirementFundsNeeded(input.fiPlanning, date, target, paidThrough)
      .retirementTarget;
  };
  const timeline = comparisonTimeline({
    baseline,
    projected,
    baselineRepository: repositories.baseline,
    scenarioRepository,
    comparisonStartDate: window.startDate,
    openingFiAccounts,
    scenarioFiAccounts,
    fiTargetAt,
    emergencyFundAnalysis: input.emergencyFundAnalysis,
  });
  const milestones = forecastMilestones(
    scenarioRepository,
    input.scenario,
    projected,
    fiTargetAt,
    scenarioFiAccounts,
  );
  const endDate = baselineWindow.at(-1)?.date ?? "";
  const comparedCompensation = comparisonCompensation(input, compensation);
  return {
    scenarioId: input.scenario.id,
    jobLoss: input.scenario.employmentStatus === "unemployed",
    forecast: { timeline, milestones },
    shortfallBorrowingRate,
    scenarioLabel:
      input.scenario.employmentStatus === "unemployed"
        ? "Job loss"
        : input.scenario.name,
    mortgageFreeTarget:
      target != null &&
      input.fiPlanning?.mortgageReserve &&
      input.fiPlanning.mortgagePaymentsInTodaysMoney?.length
        ? target - input.fiPlanning.mortgageReserve
        : undefined,
    warnings: [
      ...scenarioFlowResult.warnings,
      ...comparedCompensation.warnings,
    ],
    compensation: comparedCompensation.value,
    calculation: compensation.calculation,
    timeline: timeline.filter((p) => p.date <= endDate),
    milestones: milestones.filter((m) => m.date <= endDate),
    financialIndependenceTarget: input.financialIndependenceTarget,
    fiComparison: compareJobMoveFi(input, {
      baselineFlows: convertedCommitments(
        repositories.baseline,
        input.startDate,
        baselineSelection,
      ),
      scenarioFlows: convertedCommitments(
        scenarioRepository,
        input.startDate,
        scenarioSelection,
      ),
      baseline,
      projected,
      openingFiAccounts,
      scenarioFiAccounts,
      startDate: window.startDate,
      targetAt: fiTargetAt,
    }),
    financialIndependenceDates: {
      baseline: goalDate(
        baselineWindow.filter(({ date }) => date >= window.startDate),
        fiTargetAt,
        openingFiAccounts,
      ),
      scenario: goalDate(
        scenarioWindow.filter(({ date }) => date >= window.startDate),
        fiTargetAt,
        scenarioFiAccounts,
      ),
    },
  };
}
