import { addMonths, addYears, format, parseISO, subDays } from "date-fns";
import { taxTreatmentWrapper } from "personal-finance-contracts/account-wrapper";
import { isLiability } from "./account";
import type { PensionContributionPlan } from "./pensionContributions";
import type { PlannedMovement } from "./plannedMovements";
import {
  HousingReleaseDeficitError,
  type ProjectedMortgagePayment,
  projectRetirementCapital,
  type RetirementCapitalAccount,
  type RetirementCapitalContribution,
  type RetirementCapitalForecast,
  type RetirementCapitalForecastPoint,
  type RetirementCapitalScenario,
  type RetirementHousingRelease,
} from "./retirementCapital";
import {
  projectRetirementIncome,
  type RetirementIncomeStream,
} from "./retirementIncome";

export const RETIREMENT_PROJECTION_HORIZONS = [10, 15, 20, 30] as const;
export const RETIREMENT_CHOICE_HORIZONS = [10, 15, 20] as const;

export type RetirementProjectionHorizon =
  (typeof RETIREMENT_PROJECTION_HORIZONS)[number];

export type RetirementAssumptionSet = {
  id: string;
  name: string;
  annualReturn: number;
  annualInflation: number;
  annualSpendingChange: number;
  annualFeeRate: number;
  longevityYears: number;
  earlyReturnShock: number;
  earlyReturnShockYears: number;
};

export type RetirementProjectionFacts = {
  openingSnapshot?: boolean;
  startDate: string;
  plannedRetirementDate: string;
  annualSpending: number;
  annualNetEmploymentIncome: number;
  delayedIncomeAnnual: number;
  delayedIncomeStartDate: string;
  retirementIncomeStreams?: RetirementIncomeStream[];
  contributionPlans?: PensionContributionPlan[];
  housingReleases?: RetirementHousingRelease[];
  mortgagePayments?: readonly ProjectedMortgagePayment[];
  plannedFlows?: readonly PlannedMovement[];
  accounts: RetirementCapitalAccount[];
  withdrawalOrder: string[];
};

export type RetirementPathOptions = {
  lowerIncomeRate: number;
};

export type RetirementProjectionPath = {
  id: "stop-work" | "stay-in-work" | "reduced-work";
  name: string;
  retirementDate: string | null;
  annualNetEmploymentIncome: number;
};

export type RetirementProjectionOutcome = {
  horizonYears: RetirementProjectionHorizon;
  forecastDate: string;
  accessibleCapitalExhaustionDate: string | null;
  cashRunwayMonths: number | null;
  portfolioSurvives: boolean;
  liquidWithdrawalCapital: number;
  accessibleCapital: number;
  restrictedPensionCapital: number;
  retainedHomeEquity: number;
  liabilities: number;
  totalNetWorth: number;
  retirementIncomeCoverage: number;
  cumulativeTax: number;
  cumulativeFees: number;
  cumulativeShortfall: number;
};

export type RetirementProjectionEffects = {
  horizonYears: 20;
  earlyMarketSequence: number;
  inflation: number;
  spendingChange: number;
  delayedIncome: number;
  withdrawalTax: number;
};

export type RetirementStressPoint = {
  date: string;
  accessibleCapital: number;
  restrictedPensionCapital: number;
  cumulativeShortfall: number;
};

export type RetirementAssumptionComparison = {
  assumption: RetirementAssumptionSet;
  path: RetirementProjectionPath;
  outcomes: RetirementProjectionOutcome[];
  timeline: RetirementStressPoint[];
  effects: RetirementProjectionEffects;
};

export type RetirementPathComparison = {
  path: RetirementProjectionPath;
  assumption: RetirementAssumptionSet;
  outcomes: RetirementProjectionOutcome[];
  timeline: RetirementStressPoint[];
};

export type RetirementStopSearchInput = {
  facts: RetirementProjectionFacts;
  assumption: RetirementAssumptionSet;
  endDate: string;
};

export type RetirementProjectionRangeComparison = {
  stopSearch: RetirementStopSearchInput;
  unavailableHousingScenarios: string[];
  centralForecast: {
    assumption: RetirementAssumptionSet;
    forecast: RetirementCapitalForecast;
    scenario: RetirementCapitalScenario;
  };
  workChangeDate: string;
  assumptionComparisons: RetirementAssumptionComparison[];
  pathComparisons: RetirementPathComparison[];
  restrictions: string[];
};

function isoDate(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

function assertRate(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= -1) {
    throw new Error(`${name} must be a finite rate above -100%`);
  }
}

function validateFacts(facts: RetirementProjectionFacts): void {
  if (facts.plannedRetirementDate < facts.startDate) {
    throw new Error(
      "The planned retirement date cannot precede the start date",
    );
  }
  for (const [name, value] of [
    ["Annual spending", facts.annualSpending],
    ["Annual net employment income", facts.annualNetEmploymentIncome],
    ["Delayed annual income", facts.delayedIncomeAnnual],
    ...(facts.contributionPlans ?? []).flatMap(
      (plan) =>
        [
          ["Annual employee pension contribution", plan.annualEmployeeGross],
          ["Annual employer pension contribution", plan.annualEmployer],
        ] as const,
    ),
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${name} must be a non-negative number`);
    }
  }
}

function validateAssumption(assumption: RetirementAssumptionSet): void {
  if (assumption.name.trim() === "") {
    throw new Error("Retirement assumption sets need names");
  }
  assertRate("Annual return", assumption.annualReturn);
  assertRate("Annual inflation", assumption.annualInflation);
  assertRate("Annual spending change", assumption.annualSpendingChange);
  if (
    !Number.isFinite(assumption.annualFeeRate) ||
    assumption.annualFeeRate < 0 ||
    assumption.annualFeeRate >= 1
  ) {
    throw new Error("Annual fees must be between 0% and 100%");
  }
  if (
    !Number.isInteger(assumption.longevityYears) ||
    assumption.longevityYears < 30
  ) {
    throw new Error("Longevity horizons must be whole years of at least 30");
  }
  if (
    !Number.isInteger(assumption.earlyReturnShockYears) ||
    assumption.earlyReturnShockYears < 0
  ) {
    throw new Error(
      "Early return shock durations must be whole non-negative years",
    );
  }
  assertRate(
    "Early stressed return after fees",
    assumption.annualReturn -
      assumption.annualFeeRate +
      assumption.earlyReturnShock,
  );
}

function validatePathOptions(pathOptions: RetirementPathOptions): void {
  if (
    !Number.isFinite(pathOptions.lowerIncomeRate) ||
    pathOptions.lowerIncomeRate < 0 ||
    pathOptions.lowerIncomeRate > 1
  ) {
    throw new Error("Lower replacement income must be between 0% and 100%");
  }
}

function withdrawalSupportIssues(
  facts: RetirementProjectionFacts,
  accountsById: ReadonlyMap<string, RetirementCapitalAccount>,
): string[] {
  const issues: string[] = [];
  for (const accountId of facts.withdrawalOrder) {
    const account = accountsById.get(accountId);
    if (account == null) continue;
    if (account.accessPolicy?.taxTreatment?.kind === "unsupported") {
      issues.push(
        `${account.name}: ${account.accessPolicy.taxTreatment.reason}`,
      );
    }
    if (
      account.accessPolicy?.taxTreatment == null &&
      taxTreatmentWrapper(account.taxWrapper) !== "isa" &&
      account.assetType !== "cash"
    ) {
      issues.push(
        `${account.name}: ${account.taxWrapper ?? "taxable"} withdrawal tax has not been configured`,
      );
    }
    if (
      account.taxWrapper === "pension" &&
      account.accessPolicy?.accessibleFromDate == null
    ) {
      issues.push(`${account.name}: add a pension access date`);
    }
  }
  return issues;
}

function contributionSupportIssues(
  facts: RetirementProjectionFacts,
  accountsById: ReadonlyMap<string, RetirementCapitalAccount>,
): string[] {
  if (
    facts.contributionPlans?.some(
      (plan) =>
        plan.annualEmployeeGross + plan.annualEmployer > 0 &&
        accountsById.get(plan.accountId)?.taxWrapper !== "pension",
    )
  ) {
    return ["Pension contributions need a tracked pension account"];
  }
  return [];
}

function incomeSupportIssues(facts: RetirementProjectionFacts): string[] {
  const issues: string[] = [];
  for (const stream of facts.retirementIncomeStreams ?? []) {
    if (stream.currency !== "GBP") {
      issues.push(`${stream.name}: add a GBP exchange-rate assumption`);
    }
    if (stream.taxTreatment.kind === "unsupported") {
      issues.push(`${stream.name}: ${stream.taxTreatment.reason}`);
    }
    if (stream.interactingBenefits.length > 0) {
      issues.push(
        `${stream.name}: interacting benefits need a supported calculation`,
      );
    }
    if (
      stream.kind === "rental-income" &&
      (stream.rentalIncome?.annualResidentialFinanceCosts ?? 0) > 0
    ) {
      issues.push(
        `${stream.name}: residential finance-cost tax relief needs a supported calculation`,
      );
    }
  }
  return issues;
}

export function retirementReadinessBlockingIssues(
  facts: RetirementProjectionFacts,
): string[] {
  const accountsById = new Map(
    facts.accounts.map((account) => [account.id, account]),
  );
  const issues = [
    ...withdrawalSupportIssues(facts, accountsById),
    ...contributionSupportIssues(facts, accountsById),
    ...incomeSupportIssues(facts),
  ];
  return [...new Set(issues)];
}

function validateInput(input: {
  facts: RetirementProjectionFacts;
  assumptionSets: readonly RetirementAssumptionSet[];
  pathOptions: RetirementPathOptions;
}): void {
  const { facts, assumptionSets, pathOptions } = input;
  validateFacts(facts);
  if (
    new Set(assumptionSets.map(({ id }) => id)).size !== assumptionSets.length
  ) {
    throw new Error("Retirement assumption set IDs must be unique");
  }
  for (const assumption of assumptionSets) {
    validateAssumption(assumption);
  }
  validatePathOptions(pathOptions);
}

export function retirementProjectionPaths(
  facts: RetirementProjectionFacts,
  options: RetirementPathOptions,
): RetirementProjectionPath[] {
  return [
    {
      id: "stop-work",
      name: "Stop work",
      retirementDate: facts.plannedRetirementDate,
      annualNetEmploymentIncome: 0,
    },
    {
      id: "stay-in-work",
      name: "Stay in work",
      retirementDate: null,
      annualNetEmploymentIncome: facts.annualNetEmploymentIncome,
    },
    {
      id: "reduced-work",
      name: `Reduce earned income to ${Math.round(options.lowerIncomeRate * 100)}%`,
      retirementDate: facts.plannedRetirementDate,
      annualNetEmploymentIncome:
        facts.annualNetEmploymentIncome * options.lowerIncomeRate,
    },
  ];
}

function scenarioAccounts(
  facts: RetirementProjectionFacts,
  assumption: RetirementAssumptionSet,
  path: RetirementProjectionPath,
): RetirementCapitalAccount[] {
  const steadyReturn = assumption.annualReturn - assumption.annualFeeRate;
  // Returns are credited at month end. A one-year shock includes month 12.
  const shockMonths = assumption.earlyReturnShockYears * 12;
  const steadyFrom = isoDate(
    addMonths(parseISO(facts.startDate), shockMonths + 1),
  );
  return facts.accounts.map((account) => {
    if (isLiability(account.assetType) || account.assetType === "property") {
      return { ...account };
    }
    return {
      ...account,
      fundTax:
        account.fundTax && path.id === "reduced-work"
          ? {
              ...account.fundTax,
              retirementIncomePence: Math.round(
                account.fundTax.incomePence *
                  (facts.annualNetEmploymentIncome > 0
                    ? path.annualNetEmploymentIncome /
                      facts.annualNetEmploymentIncome
                    : 0),
              ),
            }
          : account.fundTax,
      expectedAnnualReturn:
        steadyReturn + (shockMonths ? assumption.earlyReturnShock : 0),
      expectedReturnChanges: shockMonths
        ? [{ date: steadyFrom, rate: steadyReturn }]
        : [],
    };
  });
}

// Income and contribution end dates are inclusive. Every projection point
// strictly before the work change still receives full pay.
function fullPayThrough(path: RetirementProjectionPath, endDate: string) {
  return path.retirementDate == null
    ? endDate
    : isoDate(subDays(parseISO(path.retirementDate), 1));
}

function employmentIncomeStream(input: {
  facts: RetirementProjectionFacts;
  path: RetirementProjectionPath;
  endDate: string;
  annualInflation: number;
}): RetirementIncomeStream[] {
  if (input.facts.annualNetEmploymentIncome <= 0) return [];
  const fullIncomeEndDate = fullPayThrough(input.path, input.endDate);
  const fullIncome: RetirementIncomeStream = {
    id: `employment-income-full-${input.path.id}`,
    name: "Full net employment income",
    kind: "other",
    ownerId: "household",
    amount: input.facts.annualNetEmploymentIncome,
    amountBasis: "net",
    frequency: "annual",
    currency: "GBP",
    startDate: input.facts.startDate,
    endDate: fullIncomeEndDate,
    // Reducing hours changes the amount, not the date of the next pay rise.
    inflation: {
      kind: "fixed-rate",
      annualRate: input.annualInflation,
      baseDate: input.facts.startDate,
    },
    provenance: {
      kind: "manual-estimate",
      note: "Retirement stress-range starting fact",
    },
    taxTreatment: { kind: "already-net" },
    interactingBenefits: [],
  };
  const streams: RetirementIncomeStream[] =
    fullIncomeEndDate < input.facts.startDate ? [] : [fullIncome];
  if (
    input.path.id === "reduced-work" &&
    input.path.annualNetEmploymentIncome > 0 &&
    input.path.retirementDate != null &&
    input.path.retirementDate <= input.endDate
  ) {
    streams.push({
      ...fullIncome,
      id: "employment-income-reduced-work",
      name: "Reduced net employment income",
      amount: input.path.annualNetEmploymentIncome,
      startDate: input.path.retirementDate,
      endDate: input.endDate,
    });
  }
  return streams;
}

type RetirementContributionPeriod = {
  id: "full" | "reduced";
  startDate: string;
  endDate: string;
  multiplier: number;
};

function retirementContributionPeriods(input: {
  facts: RetirementProjectionFacts;
  path: RetirementProjectionPath;
  endDate: string;
}): RetirementContributionPeriod[] {
  const fullPeriod: RetirementContributionPeriod = {
    id: "full",
    startDate: input.facts.startDate,
    endDate: fullPayThrough(input.path, input.endDate),
    multiplier: 1,
  };
  if (input.path.id !== "reduced-work") return [fullPeriod];
  return [
    fullPeriod,
    {
      id: "reduced",
      startDate: input.facts.plannedRetirementDate,
      endDate: input.endDate,
      multiplier:
        input.path.annualNetEmploymentIncome /
        Math.max(input.facts.annualNetEmploymentIncome, 1),
    },
  ];
}

function retirementContributions(input: {
  facts: RetirementProjectionFacts;
  path: RetirementProjectionPath;
  endDate: string;
}): RetirementCapitalContribution[] {
  const periods = retirementContributionPeriods(input);
  return (input.facts.contributionPlans ?? []).flatMap((plan) =>
    periods.flatMap((period) =>
      [
        {
          id: `employee-pension-${input.path.id}-${period.id}-${plan.accountId}`,
          label: "Gross employee pension contribution",
          accountId: plan.accountId,
          kind: "employee-gross" as const,
          annualAmount: plan.annualEmployeeGross * period.multiplier,
          startDate: period.startDate,
          endDate: period.endDate,
        },
        {
          id: `employer-pension-${input.path.id}-${period.id}-${plan.accountId}`,
          label: "Employer pension contribution",
          accountId: plan.accountId,
          kind: "employer" as const,
          annualAmount: plan.annualEmployer * period.multiplier,
          startDate: period.startDate,
          endDate: period.endDate,
        },
      ].filter(
        ({ annualAmount, startDate, endDate }) =>
          annualAmount > 0 && startDate <= endDate,
      ),
    ),
  );
}

function delayedIncomeStream(input: {
  facts: RetirementProjectionFacts;
  annualInflation: number;
  startDate: string;
}): RetirementIncomeStream | null {
  if (input.facts.delayedIncomeAnnual <= 0) return null;
  return {
    id: "delayed-retirement-income",
    name: "Delayed retirement income",
    kind: "other",
    ownerId: "household",
    amount: input.facts.delayedIncomeAnnual,
    amountBasis: "net",
    frequency: "annual",
    currency: "GBP",
    startDate: input.startDate,
    inflation: {
      kind: "fixed-rate",
      annualRate: input.annualInflation,
    },
    provenance: {
      kind: "manual-estimate",
      note: "Retirement stress-range starting fact",
    },
    taxTreatment: { kind: "already-net" },
    interactingBenefits: [],
  };
}

function fundTaxEmployment(
  facts: RetirementProjectionFacts,
  path: RetirementProjectionPath,
  endDate: string,
): Pick<RetirementCapitalScenario, "retirementDate" | "work"> {
  const owners = new Set(
    facts.accounts.flatMap((account) =>
      account.fundTax ? [account.ownerId ?? account.id] : [],
    ),
  );
  if (!owners.size) return {};
  const retirementDate =
    path.id !== "stay-in-work" && path.retirementDate
      ? path.retirementDate
      : isoDate(addMonths(parseISO(endDate), 1));
  return {
    retirementDate,
    work: [...owners].map((memberId) => ({
      memberId,
      startDate: facts.startDate,
      endDate: retirementDate,
      annualNetPay: 0,
      annualPension: 0,
    })),
  };
}

function buildScenario(input: {
  facts: RetirementProjectionFacts;
  assumption: RetirementAssumptionSet;
  path: RetirementProjectionPath;
  endDate: string;
}): RetirementCapitalScenario {
  const streams = [
    ...employmentIncomeStream({
      ...input,
      annualInflation: input.assumption.annualInflation,
    }),
    delayedIncomeStream({
      facts: input.facts,
      annualInflation: input.assumption.annualInflation,
      startDate: input.facts.delayedIncomeStartDate,
    }),
    ...(input.facts.retirementIncomeStreams ?? []),
  ].filter((stream): stream is RetirementIncomeStream => stream != null);
  return {
    id: `${input.assumption.id}-${input.path.id}`,
    label: `${input.assumption.name}, ${input.path.name}`,
    startDate: input.facts.startDate,
    endDate: input.endDate,
    annualSpending: input.facts.annualSpending,
    annualSpendingGrowthRate:
      (1 + input.assumption.annualInflation) *
        (1 + input.assumption.annualSpendingChange) -
      1,
    openingSnapshot: input.facts.openingSnapshot,
    accounts: scenarioAccounts(input.facts, input.assumption, input.path),
    withdrawalOrder: input.facts.withdrawalOrder,
    incomeStreams: streams,
    contributions: retirementContributions(input),
    housingReleases: input.facts.housingReleases,
    mortgagePayments: input.facts.mortgagePayments,
    plannedFlows: input.facts.plannedFlows,
    ...fundTaxEmployment(input.facts, input.path, input.endDate),
  };
}

// Only the statement income and pension contributions vary with the stop date.
export function retirementStopScenarios(input: RetirementStopSearchInput) {
  const path: RetirementProjectionPath = {
    id: "stop-work",
    name: "Stop work",
    annualNetEmploymentIncome: 0,
    retirementDate: input.facts.startDate,
  };
  return {
    retired: buildScenario({ ...input, path }),
    working: buildScenario({
      ...input,
      path: { ...path, retirementDate: null },
    }),
  };
}

function runForecast(input: {
  facts: RetirementProjectionFacts;
  assumption: RetirementAssumptionSet;
  path: RetirementProjectionPath;
  horizonYears: number;
}) {
  const scenario = buildScenario({
    ...input,
    endDate: isoDate(
      addYears(parseISO(input.facts.startDate), input.horizonYears),
    ),
  });
  return {
    assumption: input.assumption,
    scenario,
    forecast: projectRetirementCapital(scenario),
  };
}

function pointAtHorizon(
  forecast: RetirementCapitalForecast,
  forecastDate: string,
): RetirementCapitalForecastPoint {
  const point = forecast.points.findLast(({ date }) => date <= forecastDate);
  if (point == null) throw new Error("Retirement forecast produced no points");
  return point;
}

function paymentPoints(forecast: RetirementCapitalForecast, through: string) {
  return forecast.points.filter(
    (point) => !point.openingSnapshot && point.date <= through,
  );
}

function outcomeFromForecast(
  forecast: RetirementCapitalForecast,
  horizonYears: RetirementProjectionHorizon,
  startDate: string,
): RetirementProjectionOutcome {
  const forecastDate = isoDate(addYears(parseISO(startDate), horizonYears));
  const points = paymentPoints(forecast, forecastDate);
  const point = pointAtHorizon(forecast, forecastDate);
  const totalSpending = points.reduce(
    (sum, item) => sum + item.spendingRequired,
    0,
  );
  const totalIncome = points.reduce(
    (sum, item) =>
      sum +
      item.retirementIncome.streams
        .filter(({ streamId }) => !streamId.startsWith("employment-income-"))
        .reduce((streamSum, stream) => streamSum + stream.netAmount, 0),
    0,
  );
  const cumulativeShortfall = points.reduce(
    (sum, item) => sum + item.spendingShortfall,
    0,
  );
  const exhaustionDate =
    forecast.accessibleCapitalExhaustionDate != null &&
    forecast.accessibleCapitalExhaustionDate <= point.date
      ? forecast.accessibleCapitalExhaustionDate
      : null;
  return {
    horizonYears,
    forecastDate: point.date,
    accessibleCapitalExhaustionDate: exhaustionDate,
    cashRunwayMonths:
      exhaustionDate == null
        ? null
        : points.findIndex(({ date }) => date === exhaustionDate),
    portfolioSurvives: cumulativeShortfall === 0,
    liquidWithdrawalCapital: point.liquidWithdrawalCapital,
    accessibleCapital: point.accessibleCapital,
    restrictedPensionCapital: point.restrictedPensionCapital,
    retainedHomeEquity: point.retainedHomeEquity,
    liabilities: point.liabilities,
    totalNetWorth: point.totalNetWorth,
    retirementIncomeCoverage:
      totalSpending === 0 ? 1 : totalIncome / totalSpending,
    cumulativeTax: points.reduce((sum, item) => sum + item.tax, 0),
    cumulativeFees: points.reduce((sum, item) => sum + item.fees, 0),
    cumulativeShortfall,
  };
}

function cumulativeSpending(
  annualSpending: number,
  annualGrowthRate: number,
  payments: number,
): number {
  let total = 0;
  for (let month = 0; month < payments; month += 1) {
    total += (annualSpending / 12) * (1 + annualGrowthRate) ** (month / 12);
  }
  return total;
}

function earlySequenceEffect(input: {
  facts: RetirementProjectionFacts;
  assumption: RetirementAssumptionSet;
  horizonYears: number;
}): number {
  const openingInvestedCapital = input.facts.accounts
    .filter(
      (account) =>
        account.balance > 0 &&
        !isLiability(account.assetType) &&
        account.assetType !== "property",
    )
    .reduce((sum, account) => sum + account.balance, 0);
  const shockYears = Math.min(
    input.assumption.earlyReturnShockYears,
    input.horizonYears,
  );
  const steadyReturn =
    input.assumption.annualReturn - input.assumption.annualFeeRate;
  const shockedReturn = steadyReturn + input.assumption.earlyReturnShock;
  return (
    openingInvestedCapital *
      (1 + shockedReturn) ** shockYears *
      (1 + steadyReturn) ** (input.horizonYears - shockYears) -
    openingInvestedCapital * (1 + steadyReturn) ** input.horizonYears
  );
}

function delayedIncomeEffect(
  facts: RetirementProjectionFacts,
  annualInflation: number,
  points: readonly RetirementCapitalForecastPoint[],
): number {
  const stream = delayedIncomeStream({
    facts,
    annualInflation,
    startDate: facts.plannedRetirementDate,
  });
  if (!stream) return 0;
  let effect = 0;
  for (const { date } of points) {
    if (date >= facts.delayedIncomeStartDate) break;
    if (date >= stream.startDate) {
      effect -= projectRetirementIncome({ date, streams: [stream] }).netAmount;
    }
  }
  return effect;
}

function effectsAtTwentyYears(input: {
  facts: RetirementProjectionFacts;
  assumption: RetirementAssumptionSet;
  forecast: RetirementCapitalForecast;
}): RetirementProjectionEffects {
  const horizonYears = 20;
  const date = isoDate(addYears(parseISO(input.facts.startDate), horizonYears));
  const points = paymentPoints(input.forecast, date);
  const combinedSpendingGrowth =
    (1 + input.assumption.annualInflation) *
      (1 + input.assumption.annualSpendingChange) -
    1;
  const totalSpending = cumulativeSpending(
    input.facts.annualSpending,
    combinedSpendingGrowth,
    points.length,
  );
  return {
    horizonYears,
    earlyMarketSequence: earlySequenceEffect({ ...input, horizonYears }),
    inflation:
      cumulativeSpending(
        input.facts.annualSpending,
        input.assumption.annualSpendingChange,
        points.length,
      ) - totalSpending,
    spendingChange:
      cumulativeSpending(
        input.facts.annualSpending,
        input.assumption.annualInflation,
        points.length,
      ) - totalSpending,
    delayedIncome: delayedIncomeEffect(
      input.facts,
      input.assumption.annualInflation,
      points,
    ),
    withdrawalTax: -points.reduce((sum, point) => sum + point.tax, 0),
  };
}

function forecastRestrictions(forecast: RetirementCapitalForecast): string[] {
  const restrictions = forecast.points.flatMap((point) => [
    ...point.restrictions.map(({ detail }) => detail),
    ...point.retirementIncome.issues.map(({ detail }) => detail),
  ]);
  return [...new Set(restrictions)];
}

function retirementStressTimeline(
  forecast: RetirementCapitalForecast,
  annualInflation: number,
): RetirementStressPoint[] {
  // Discount each gap when it occurs so later inflation cannot shrink past shortfalls.
  let cumulativeShortfall = 0;
  return forecast.points.map(
    (
      { date, accessibleCapital, restrictedPensionCapital, spendingShortfall },
      month,
    ) => {
      const priceLevel = (1 + annualInflation) ** (month / 12);
      cumulativeShortfall += spendingShortfall / priceLevel;
      return {
        date,
        accessibleCapital: accessibleCapital / priceLevel,
        restrictedPensionCapital: restrictedPensionCapital / priceLevel,
        cumulativeShortfall,
      };
    },
  );
}

function plannedForecasts(
  facts: RetirementProjectionFacts,
  assumptionSets: readonly RetirementAssumptionSet[],
  path: RetirementProjectionPath,
) {
  const central =
    assumptionSets.find(({ id }) => id === "central") ?? assumptionSets[0];
  if (!central)
    throw new Error("At least one retirement assumption set is required");
  const project = (assumption: RetirementAssumptionSet) =>
    runForecast({
      facts,
      assumption,
      path,
      horizonYears: assumption.longevityYears,
    });
  const chosen = project(central);
  const unavailableHousingScenarios: string[] = [];
  const forecasts = assumptionSets.flatMap((assumption) => {
    if (assumption === central) return [chosen];
    try {
      return [project(assumption)];
    } catch (error) {
      // Missed instalments can leave a larger payoff in this scenario alone.
      if (!(error instanceof HousingReleaseDeficitError)) throw error;
      unavailableHousingScenarios.push(assumption.name);
      return [];
    }
  });
  return { chosen, forecasts, unavailableHousingScenarios };
}

export function compareRetirementProjectionRanges(input: {
  facts: RetirementProjectionFacts;
  assumptionSets: readonly RetirementAssumptionSet[];
  pathOptions: RetirementPathOptions;
}): RetirementProjectionRangeComparison {
  validateInput(input);
  const blockingIssues = retirementReadinessBlockingIssues(input.facts);
  if (blockingIssues.length > 0) {
    throw new Error(
      `Cannot show retirement forecast: ${blockingIssues.join("; ")}`,
    );
  }
  const paths = retirementProjectionPaths(input.facts, input.pathOptions);
  const plannedPath = paths[0] as RetirementProjectionPath;
  const { chosen, forecasts, unavailableHousingScenarios } = plannedForecasts(
    input.facts,
    input.assumptionSets,
    plannedPath,
  );
  const assumptionComparisons = forecasts.map(({ assumption, forecast }) => ({
    assumption,
    path: plannedPath,
    timeline: retirementStressTimeline(forecast, assumption.annualInflation),
    outcomes: RETIREMENT_PROJECTION_HORIZONS.map((horizon) =>
      outcomeFromForecast(forecast, horizon, input.facts.startDate),
    ),
    effects: effectsAtTwentyYears({
      facts: input.facts,
      assumption,
      forecast,
    }),
  }));
  const { assumption: central, forecast: centralForecast } = chosen;
  const pathComparisons = paths.map((path) => {
    const forecast =
      path.id === "stop-work"
        ? centralForecast
        : runForecast({
            facts: input.facts,
            assumption: central,
            path,
            horizonYears: central.longevityYears,
          }).forecast;
    return {
      path,
      assumption: central,
      timeline: retirementStressTimeline(forecast, central.annualInflation),
      outcomes: RETIREMENT_CHOICE_HORIZONS.map((horizon) =>
        outcomeFromForecast(forecast, horizon, input.facts.startDate),
      ),
    };
  });
  return {
    centralForecast: chosen,
    stopSearch: {
      facts: input.facts,
      assumption: central,
      endDate: chosen.scenario.endDate,
    },
    workChangeDate: input.facts.plannedRetirementDate,
    assumptionComparisons,
    pathComparisons,
    unavailableHousingScenarios,
    restrictions: forecastRestrictions(centralForecast),
  };
}
