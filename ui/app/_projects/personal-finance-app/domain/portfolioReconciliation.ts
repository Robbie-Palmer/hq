import { addMonths, format, parseISO } from "date-fns";
import {
  accountLiquidity,
  effectiveExpectedReturn,
  isLiability,
} from "./account";
import { realRate } from "./assetTrackerAnalytics";
import { DEFAULT_WITHDRAWAL_RATE } from "./assetTrackerData";
import { getNetWorthTimeSeries } from "./assetTrackerQueries";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import type { NetWorthDataPoint } from "./assetTrackerViews";
import { type CapitalFlow, capitalFlowKind } from "./capitalFlow";
import type { IncomeRecord } from "./incomeRecord";
import {
  advanceMortgageTerms,
  buildMortgageSchedule,
  type MortgageCashFlowSummary,
  summarizeMortgageCashFlow,
} from "./mortgage";
import {
  convertAccountAmountAtDate,
  convertMoneyAtDate,
  latestValuedBalances,
} from "./portfolioValuation";
import {
  monthlyAmount,
  monthlyReceivedAmount,
  type RecurringFlow,
  recurringFlowReceivedMoney,
} from "./recurringFlow";
import {
  buildRunwayForecast,
  type RunwayForecastPoint,
} from "./runwayForecast";
import {
  activeSpendingBaseline,
  type SpendingBaseline,
} from "./spendingBaseline";

const DAYS_PER_YEAR = 365.2425;
export const FI_PROJECTION_MAX_YEARS = 100;

export type PortfolioReconciliationPeriod = {
  startDate: string;
  endDate: string;
  openingNetWorth: number;
  closingNetWorth: number;
  income: number;
  /** Deposits less withdrawals across every account during the period. */
  netCapitalFlow: number;
  /** Capital retained from the income being reconciled, including debt principal. */
  personalCapitalFlow: number;
  /** The part of personal capital that paid down debt principal. */
  debtPrincipalFlow: number;
  /** Employer contributions, gifts, and other capital outside entered income. */
  externalCapitalFlow: number;
  /** Whether retained income came from recorded flows or a balance-change fallback. */
  retainedIncomeSource: "recorded-flows" | "balance-change";
  /** Closing net worth − opening net worth − net capital flow. */
  valuationGain: number;
  /** Income not retained on the complete balance sheet. */
  expenditure: number;
  /** Expenditure plus debt principal paid during the period. */
  currentExpenditure: number;
  days: number;
  annualizedExpenditure: number;
  annualizedCurrentExpenditure: number;
};

export type PortfolioFinancialIndependence = {
  periods: PortfolioReconciliationPeriod[];
  /** Spending derived from balance-sheet history, even when a saved baseline is selected. */
  reconciledAnnualExpenditure: number | null;
  reconciledAnnualCurrentExpenditure: number | null;
  representativeAnnualExpenditure: number | null;
  representativeAnnualCurrentExpenditure: number | null;
  spendingBasis: SpendingForecastBasis;
  /** Scheduled mortgage cash needed in the next 12 payments. */
  mortgageCashFlow: MortgageCashFlowSummary | null;
  /** Current household cash requirement while scheduled mortgages remain. */
  annualCashFlowWhileMortgage: number | null;
  /** Ongoing expenditure after scheduled mortgage interest and fees end. */
  annualExpenditureAfterMortgage: number | null;
  /** Active compensation-based saving, falling back to the historical median. */
  representativeAnnualSavings: number | null;
  /** Active compensation savings rate, falling back to the historical rate. */
  savingsRate: number | null;
  /** Active take-home income left after long-term expenditure, as a rate. */
  takeHomeSavingsRate: number | null;
  /** Present when active recurring compensation replaces the historical savings basis. */
  currentCompensation: PortfolioCurrentCompensation | null;
  /** Positive balances in open accounts classified as cash. */
  emergencyFund: number;
  emergencyFundMonths: number | null;
  runway: FinancialRunway;
  runwayForecast: RunwayForecastPoint[];
  essentialOnlyRunwayForecast: RunwayForecastPoint[];
  target: number | null;
  progress: number | null;
  /** Expected annual portfolio return after inflation, weighted by balance. */
  expectedRealReturn: number | null;
  projection: PortfolioFiProjectionPoint[];
  projectedFiDate: string | null;
  yearsToFi: number | null;
};

export type SpendingForecastBasis = {
  kind: "manual" | "reconciled";
  baselineId: string | null;
  version: number | null;
  effectiveDate: string | null;
  currency: string;
  annualEssentialSpending: number | null;
  annualDiscretionarySpending: number | null;
  annualDebtCashFlow: number | null;
  sourceNotes?: string;
};

type SelectedSpending = {
  annualExpenditure: number | null;
  annualCurrentExpenditure: number | null;
  annualEssentialSpending: number | null;
  baseline: SpendingBaseline | null;
  basis: SpendingForecastBasis;
};

export type FinancialRunwayPool = {
  balance: number;
  months: number | null;
};

export type FinancialRunway = {
  cash: FinancialRunwayPool;
  /** Cash plus investments that can be sold without access restrictions. */
  liquid: FinancialRunwayPool;
  /** Net worth across every account, including liabilities. */
  total: FinancialRunwayPool;
};

export type PortfolioCurrentCompensation = {
  annualTakeHomeIncome: number;
  annualTakeHomeSavings: number;
  annualEmployeePensionContribution: number;
  annualEmployerPensionContribution: number;
};

export type PortfolioFiProjectionPoint = {
  date: string;
  /** Projected portfolio value expressed in today's money. */
  projected: number;
};

function portfolioMortgageCashFlow(
  repository: AssetTrackerRepository,
  asOfDate: string,
): MortgageCashFlowSummary | null {
  const summaries = Array.from(repository.accounts.values()).flatMap(
    (account) => {
      if (
        account.assetType !== "mortgage" ||
        account.closedAt != null ||
        account.mortgageTerms == null
      ) {
        return [];
      }
      const latest = repository.snapshots
        .filter(
          (snapshot) =>
            snapshot.accountId === account.id && snapshot.date <= asOfDate,
        )
        .toSorted((a, b) => a.date.localeCompare(b.date))
        .at(-1);
      if (latest == null || latest.balance >= 0) return [];
      const schedule = buildMortgageSchedule({
        openingBalance: latest.balance,
        initialAnnualRate: account.expectedAnnualReturn,
        rateChanges: account.expectedReturnChanges,
        terms: advanceMortgageTerms(account.mortgageTerms, latest.date),
      });
      const summary = summarizeMortgageCashFlow(schedule, asOfDate);
      if (summary == null) return [];
      const convert = (amount: number) =>
        convertAccountAmountAtDate(repository, account.id, amount, asOfDate);
      const annualRequiredCashFlow = convert(summary.annualRequiredCashFlow);
      const annualEconomicCost = convert(summary.annualEconomicCost);
      const annualPrincipal = convert(summary.annualPrincipal);
      return annualRequiredCashFlow == null ||
        annualEconomicCost == null ||
        annualPrincipal == null
        ? []
        : [
            {
              annualRequiredCashFlow,
              annualEconomicCost,
              annualPrincipal,
              payoffDate: summary.payoffDate,
            },
          ];
    },
  );
  if (summaries.length === 0) return null;
  return {
    annualRequiredCashFlow: summaries.reduce(
      (sum, summary) => sum + summary.annualRequiredCashFlow,
      0,
    ),
    annualEconomicCost: summaries.reduce(
      (sum, summary) => sum + summary.annualEconomicCost,
      0,
    ),
    annualPrincipal: summaries.reduce(
      (sum, summary) => sum + summary.annualPrincipal,
      0,
    ),
    payoffDate: summaries
      .map((summary) => summary.payoffDate)
      .toSorted((a, b) => a.localeCompare(b))
      .at(-1) as string,
  };
}

function mortgageAdjustedExpenditure(
  annualExpenditure: number | null,
  mortgage: MortgageCashFlowSummary | null,
): {
  annualCashFlowWhileMortgage: number | null;
  annualExpenditureAfterMortgage: number | null;
} {
  if (annualExpenditure == null) {
    return {
      annualCashFlowWhileMortgage: null,
      annualExpenditureAfterMortgage: null,
    };
  }
  const annualExpenditureAfterMortgage = Math.max(
    annualExpenditure - (mortgage?.annualEconomicCost ?? 0),
    0,
  );
  return {
    annualCashFlowWhileMortgage:
      annualExpenditureAfterMortgage + (mortgage?.annualRequiredCashFlow ?? 0),
    annualExpenditureAfterMortgage,
  };
}

function selectedMortgageAdjustedExpenditure(
  spending: SelectedSpending,
  mortgage: MortgageCashFlowSummary | null,
): {
  annualCashFlowWhileMortgage: number | null;
  annualExpenditureAfterMortgage: number | null;
} {
  if (spending.baseline == null) {
    return mortgageAdjustedExpenditure(spending.annualExpenditure, mortgage);
  }
  return {
    annualCashFlowWhileMortgage: spending.annualCurrentExpenditure,
    annualExpenditureAfterMortgage:
      spending.annualExpenditure == null
        ? null
        : Math.max(
            spending.annualExpenditure - (mortgage?.annualEconomicCost ?? 0),
            0,
          ),
  };
}

function buildEssentialOnlyRunwayForecast(
  repository: AssetTrackerRepository,
  spending: SelectedSpending,
  startDate: string,
): RunwayForecastPoint[] {
  if (spending.annualEssentialSpending == null) return [];
  return buildRunwayForecast({
    repository,
    annualExpenditure: spending.annualEssentialSpending,
    annualCurrentExpenditure:
      spending.annualEssentialSpending +
      (spending.basis.annualDebtCashFlow ?? 0),
    startDate,
  });
}

function selectSpending(
  repository: AssetTrackerRepository,
  asOfDate: string,
  reconciledAnnualExpenditure: number | null,
  reconciledAnnualCurrentExpenditure: number | null,
): SelectedSpending {
  const baseline = activeSpendingBaseline(
    repository.spendingBaselines,
    asOfDate,
  );
  if (baseline == null) {
    return {
      annualExpenditure: reconciledAnnualExpenditure,
      annualCurrentExpenditure: reconciledAnnualCurrentExpenditure,
      annualEssentialSpending: null,
      baseline: null,
      basis: {
        kind: "reconciled",
        baselineId: null,
        version: null,
        effectiveDate: null,
        currency: repository.settings.baseCurrency,
        annualEssentialSpending: null,
        annualDiscretionarySpending: reconciledAnnualExpenditure,
        annualDebtCashFlow:
          reconciledAnnualExpenditure == null ||
          reconciledAnnualCurrentExpenditure == null
            ? null
            : Math.max(
                reconciledAnnualCurrentExpenditure -
                  reconciledAnnualExpenditure,
                0,
              ),
      },
    };
  }
  const converted = [
    baseline.annualEssentialSpending,
    baseline.annualDiscretionarySpending,
    baseline.annualDebtCashFlow,
  ].map((amount) =>
    convertMoneyAtDate(
      repository,
      { amount, currency: baseline.currency },
      asOfDate,
    ),
  );
  const [essential, discretionary, debt] = converted;
  if (essential == null || discretionary == null || debt == null) {
    return {
      annualExpenditure: null,
      annualCurrentExpenditure: null,
      annualEssentialSpending: null,
      baseline,
      basis: {
        kind: baseline.source.kind,
        baselineId: baseline.id,
        version: baseline.version,
        effectiveDate: baseline.effectiveDate,
        currency: repository.settings.baseCurrency,
        annualEssentialSpending: null,
        annualDiscretionarySpending: null,
        annualDebtCashFlow: null,
        sourceNotes: baseline.sourceNotes,
      },
    };
  }
  return {
    annualExpenditure: essential + discretionary,
    annualCurrentExpenditure: essential + discretionary + debt,
    annualEssentialSpending: essential,
    baseline,
    basis: {
      kind: baseline.source.kind,
      baselineId: baseline.id,
      version: baseline.version,
      effectiveDate: baseline.effectiveDate,
      currency: repository.settings.baseCurrency,
      annualEssentialSpending: essential,
      annualDiscretionarySpending: discretionary,
      annualDebtCashFlow: debt,
      sourceNotes: baseline.sourceNotes,
    },
  };
}

function calendarDaysBetween(start: string, end: string): number {
  const [startYear, startMonth, startDay] = start.split("-").map(Number);
  const [endYear, endMonth, endDay] = end.split("-").map(Number);
  return (
    (Date.UTC(endYear ?? 0, (endMonth ?? 1) - 1, endDay ?? 1) -
      Date.UTC(startYear ?? 0, (startMonth ?? 1) - 1, startDay ?? 1)) /
    86_400_000
  );
}

function latestPointBefore(
  series: readonly NetWorthDataPoint[],
  date: string,
): NetWorthDataPoint | null {
  let latest: NetWorthDataPoint | null = null;
  for (const point of series) {
    if (point.date >= date) break;
    latest = point;
  }
  return latest;
}

function pointAsOf(
  series: readonly NetWorthDataPoint[],
  date: string,
): NetWorthDataPoint | null {
  let latest: NetWorthDataPoint | null = null;
  for (const point of series) {
    if (point.date > date) break;
    latest = point;
  }
  return latest;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  return lower == null || upper == null ? null : (lower + upper) / 2;
}

function reconcileRetainedIncome(
  periodFlows: readonly CapitalFlow[],
  balanceChange: number,
): Pick<
  PortfolioReconciliationPeriod,
  | "netCapitalFlow"
  | "retainedIncomeSource"
  | "valuationGain"
  | "personalCapitalFlow"
  | "debtPrincipalFlow"
  | "externalCapitalFlow"
> {
  if (periodFlows.length === 0) {
    return {
      netCapitalFlow: balanceChange,
      personalCapitalFlow: balanceChange,
      debtPrincipalFlow: 0,
      externalCapitalFlow: 0,
      retainedIncomeSource: "balance-change",
      valuationGain: 0,
    };
  }
  let netCapitalFlow = 0;
  let personalCapitalFlow = 0;
  let debtPrincipalFlow = 0;
  let externalCapitalFlow = 0;
  for (const flow of periodFlows) {
    netCapitalFlow += flow.amount;
    const kind = capitalFlowKind(flow);
    if (kind === "external") {
      externalCapitalFlow += flow.amount;
    } else {
      personalCapitalFlow += flow.amount;
      if (kind === "debtPrincipal") debtPrincipalFlow += flow.amount;
    }
  }
  return {
    netCapitalFlow,
    personalCapitalFlow,
    debtPrincipalFlow,
    externalCapitalFlow,
    retainedIncomeSource: "recorded-flows",
    valuationGain: balanceChange - netCapitalFlow,
  };
}

/**
 * Reconciles each imported income period against the complete balance sheet:
 *
 * opening net worth + income − long-term expenditure + external capital
 * + valuation gain = closing net worth
 *
 * Signed capital flows across all accounts cancel internal transfers. Personal
 * saving and debt principal are retained income. External capital, such as an
 * employer pension contribution, increases the portfolio without reducing
 * spending derived from the user's entered income. Current expenditure adds
 * debt principal back to long-term expenditure because it is a cash commitment
 * that ends when the debt is repaid.
 *
 * When no flows are recorded for a period, the total balance-sheet change is
 * used as retained income and valuation gain is assumed to be zero. The first
 * income row uses the latest earlier balance-sheet observation as its opening
 * boundary; subsequent rows use the previous income date.
 */
function reconcileIncomePeriod(
  repository: AssetTrackerRepository,
  netWorth: readonly NetWorthDataPoint[],
  income: readonly IncomeRecord[],
  index: number,
): PortfolioReconciliationPeriod | null {
  const record = income[index];
  if (record == null) return null;
  const previousIncome = income[index - 1];
  const opening = previousIncome
    ? pointAsOf(netWorth, previousIncome.date)
    : latestPointBefore(netWorth, record.date);
  const closing = pointAsOf(netWorth, record.date);
  if (opening?.total == null || closing?.total == null) return null;

  const startDate = previousIncome?.date ?? opening.date;
  if (opening.date !== startDate || closing.date !== record.date) return null;
  const days = calendarDaysBetween(startDate, record.date);
  if (!Number.isFinite(days) || days <= 0 || closing.date <= opening.date) {
    return null;
  }
  const incomeAmount = convertMoneyAtDate(repository, record, record.date);
  if (incomeAmount == null) return null;

  const nativePeriodFlows = repository.capitalFlows.filter(
    (flow) => flow.date > startDate && flow.date <= record.date,
  );
  const periodFlows = nativePeriodFlows.flatMap((flow) => {
    const amount = convertAccountAmountAtDate(
      repository,
      flow.accountId,
      flow.amount,
      flow.date,
    );
    return amount == null ? [] : [{ ...flow, amount }];
  });
  if (periodFlows.length !== nativePeriodFlows.length) return null;
  const balanceChange = closing.total - opening.total;
  const retainedIncome = reconcileRetainedIncome(periodFlows, balanceChange);
  const expenditure = incomeAmount - retainedIncome.personalCapitalFlow;
  const currentExpenditure = expenditure + retainedIncome.debtPrincipalFlow;

  return {
    startDate,
    endDate: record.date,
    openingNetWorth: opening.total,
    closingNetWorth: closing.total,
    income: incomeAmount,
    ...retainedIncome,
    expenditure,
    currentExpenditure,
    days,
    annualizedExpenditure: (expenditure * DAYS_PER_YEAR) / days,
    annualizedCurrentExpenditure: (currentExpenditure * DAYS_PER_YEAR) / days,
  };
}

export function reconcilePortfolio(
  repository: AssetTrackerRepository,
): PortfolioReconciliationPeriod[] {
  const snapshotDates = new Set(
    repository.snapshots.map((snapshot) => snapshot.date),
  );
  const netWorth = getNetWorthTimeSeries(repository).filter((point) =>
    snapshotDates.has(point.date),
  );
  const income = repository.incomeHistory.toSorted((a, b) =>
    a.date.localeCompare(b.date),
  );
  return income.flatMap((_, index) => {
    const period = reconcileIncomePeriod(repository, netWorth, income, index);
    return period == null ? [] : [period];
  });
}

const RECENT_PERIOD_COUNT = 12;

function medianAnnualizedRecentPeriods(
  periods: readonly PortfolioReconciliationPeriod[],
  selectAmount: (period: PortfolioReconciliationPeriod) => number,
): number | null {
  const recent = periods
    .toSorted((a, b) => a.endDate.localeCompare(b.endDate))
    .filter((period) => {
      const amount = selectAmount(period);
      return Number.isFinite(amount) && amount >= 0 && period.days > 0;
    })
    .slice(-RECENT_PERIOD_COUNT);
  return median(
    recent.map(
      (period) => (selectAmount(period) * DAYS_PER_YEAR) / period.days,
    ),
  );
}

/** Median of the latest 12 periods, using recent nominal spending only. */
export function representativeAnnualExpenditure(
  periods: readonly PortfolioReconciliationPeriod[],
): number | null {
  return medianAnnualizedRecentPeriods(periods, (period) => period.expenditure);
}

/** Current spending includes debt principal that will end at payoff. */
export function representativeAnnualCurrentExpenditure(
  periods: readonly PortfolioReconciliationPeriod[],
): number | null {
  return medianAnnualizedRecentPeriods(
    periods,
    (period) => period.currentExpenditure,
  );
}

/** Median annualised total capital added resists one unusually lumpy period. */
export function representativeAnnualSavings(
  periods: readonly PortfolioReconciliationPeriod[],
): number | null {
  return median(
    periods
      .map((period) => (period.netCapitalFlow * DAYS_PER_YEAR) / period.days)
      .filter(Number.isFinite),
  );
}

function isActiveCompensationFlow(
  repository: AssetTrackerRepository,
  flow: RecurringFlow,
  asOfDate: string,
): boolean {
  const destination =
    flow.toAccountId == null ? null : repository.accounts.get(flow.toAccountId);
  return (
    flow.compensationKind != null &&
    (destination?.closedAt == null || destination.closedAt > asOfDate) &&
    flow.startDate <= asOfDate &&
    (flow.endDate == null || flow.endDate >= asOfDate)
  );
}

function annualCompensationAmount(
  repository: AssetTrackerRepository,
  flow: RecurringFlow,
  asOfDate: string,
): number | null {
  const flowMoney = recurringFlowReceivedMoney(flow);
  if (flowMoney == null) return 0;
  const baseAmount = convertMoneyAtDate(repository, flowMoney, asOfDate);
  if (baseAmount == null) return null;
  return baseAmount * (monthlyReceivedAmount(flow) / flowMoney.amount) * 12;
}

export function getCurrentCompensationAmounts(
  repository: AssetTrackerRepository,
  asOfDate: string,
  shareOf: (flow: RecurringFlow) => number = () => 1,
): Omit<PortfolioCurrentCompensation, "annualTakeHomeSavings"> | null {
  let annualTakeHomeIncome = 0;
  let annualEmployeePensionContribution = 0;
  let annualEmployerPensionContribution = 0;
  for (const flow of repository.recurringFlows) {
    if (!isActiveCompensationFlow(repository, flow, asOfDate)) continue;
    const share = shareOf(flow);
    if (share <= 0) continue;
    const fullAnnualAmount = annualCompensationAmount(
      repository,
      flow,
      asOfDate,
    );
    if (fullAnnualAmount == null) return null;
    const annualAmount = fullAnnualAmount * share;
    switch (flow.compensationKind) {
      case "takeHomeIncome":
      case "sideIncome":
        annualTakeHomeIncome += annualAmount;
        break;
      case "employeePension":
        annualEmployeePensionContribution += annualAmount;
        break;
      case "employerPension":
        annualEmployerPensionContribution += annualAmount;
        break;
    }
  }

  return {
    annualTakeHomeIncome,
    annualEmployeePensionContribution,
    annualEmployerPensionContribution,
  };
}

export function getCurrentRecurringPayBasis(
  repository: AssetTrackerRepository,
  asOfDate: string,
  shareOf: (flow: RecurringFlow) => number,
) {
  const pay = repository.recurringFlows
    .filter(
      (flow) =>
        flow.compensationKind === "takeHomeIncome" &&
        isActiveCompensationFlow(repository, flow, asOfDate),
    )
    .map((flow) => ({ flow, share: shareOf(flow) }))
    .filter(({ share }) => share > 0);
  const gross = pay.map(({ flow, share }) =>
    flow.grossAmount == null
      ? null
      : convertMoneyAtDate(
          repository,
          {
            amount:
              monthlyAmount({ ...flow, amount: flow.grossAmount }) * 12 * share,
            currency: flow.currency,
          },
          asOfDate,
        ),
  );
  return {
    annualRecordedGrossPay:
      gross.length > 0 && gross.every((value) => value != null)
        ? gross.reduce((total, value) => total + value, 0)
        : null,
    latestRecordedPayStart: pay.reduce<string | null>(
      (latest, { flow }) =>
        latest == null || flow.startDate > latest ? flow.startDate : latest,
      null,
    ),
  };
}

function currentCompensation(
  repository: AssetTrackerRepository,
  annualExpenditure: number | null,
  asOfDate: string,
): PortfolioCurrentCompensation | null {
  if (annualExpenditure == null) return null;
  const amounts = getCurrentCompensationAmounts(repository, asOfDate);
  if (amounts == null || amounts.annualTakeHomeIncome <= 0) return null;
  return {
    ...amounts,
    annualTakeHomeSavings: amounts.annualTakeHomeIncome - annualExpenditure,
  };
}

function expectedPortfolioRealReturn(
  repository: AssetTrackerRepository,
  balances: ReadonlyMap<string, number>,
  currentNetWorth: number,
  asOfDate: string,
): number | null {
  if (!Number.isFinite(currentNetWorth) || currentNetWorth === 0) return null;
  let expectedAnnualChange = 0;
  for (const account of repository.accounts.values()) {
    if (account.closedAt != null) continue;
    expectedAnnualChange +=
      (balances.get(account.id) ?? 0) *
      effectiveExpectedReturn(account, asOfDate);
  }
  const nominal = expectedAnnualChange / currentNetWorth;
  const inflation = repository.settings.expectedAnnualInflation;
  if (!Number.isFinite(nominal) || nominal <= -1 || inflation <= -1) {
    return null;
  }
  const expectedReal = realRate(nominal, inflation);
  return Number.isFinite(expectedReal) && expectedReal > -1
    ? expectedReal
    : null;
}

function buildFiProjection(input: {
  startDate: string;
  currentNetWorth: number;
  target: number;
  annualSavings: number;
  expectedRealReturn: number;
}): {
  projection: PortfolioFiProjectionPoint[];
  projectedFiDate: string | null;
  yearsToFi: number | null;
} {
  const projection: PortfolioFiProjectionPoint[] = [
    { date: input.startDate, projected: input.currentNetWorth },
  ];
  if (input.currentNetWorth >= input.target) {
    return {
      projection,
      projectedFiDate: input.startDate,
      yearsToFi: 0,
    };
  }

  const monthlyReturn = (1 + input.expectedRealReturn) ** (1 / 12) - 1;
  const monthlySavings = input.annualSavings / 12;
  const start = parseISO(input.startDate);
  let balance = input.currentNetWorth;
  const maxMonths = FI_PROJECTION_MAX_YEARS * 12;
  for (let month = 1; month <= maxMonths; month++) {
    balance = balance * (1 + monthlyReturn) + monthlySavings;
    const date = format(addMonths(start, month), "yyyy-MM-dd");
    projection.push({
      date,
      projected: Math.round(balance * 100) / 100,
    });
    if (balance >= input.target) {
      return {
        projection,
        projectedFiDate: date,
        yearsToFi: month / 12,
      };
    }
  }
  return { projection, projectedFiDate: null, yearsToFi: null };
}

export function getPortfolioFinancialIndependence(
  repository: AssetTrackerRepository,
  asOfDate: string,
): PortfolioFinancialIndependence {
  const periods = reconcilePortfolio(repository);
  const reconciledAnnualExpenditure = representativeAnnualExpenditure(periods);
  const reconciledAnnualCurrentExpenditure =
    representativeAnnualCurrentExpenditure(periods);
  const selectedSpending = selectSpending(
    repository,
    asOfDate,
    reconciledAnnualExpenditure,
    reconciledAnnualCurrentExpenditure,
  );
  const { annualExpenditure, annualCurrentExpenditure } = selectedSpending;
  const mortgageCashFlow = portfolioMortgageCashFlow(repository, asOfDate);
  const { annualCashFlowWhileMortgage, annualExpenditureAfterMortgage } =
    selectedMortgageAdjustedExpenditure(selectedSpending, mortgageCashFlow);
  const historicalAnnualSavings = representativeAnnualSavings(periods);
  const totalIncome = periods.reduce((sum, period) => sum + period.income, 0);
  const totalSavings = periods.reduce(
    (sum, period) => sum + period.personalCapitalFlow,
    0,
  );
  const historicalSavingsRate =
    totalIncome > 0 ? totalSavings / totalIncome : null;
  const withdrawalRate =
    repository.settings.withdrawalRate ?? DEFAULT_WITHDRAWAL_RATE;
  const target =
    annualExpenditureAfterMortgage == null ||
    !Number.isFinite(withdrawalRate) ||
    withdrawalRate <= 0 ||
    withdrawalRate > 1
      ? null
      : annualExpenditureAfterMortgage / withdrawalRate;
  const valuedBalances = latestValuedBalances(repository);
  const currentNetWorthValue = getNetWorthTimeSeries(repository).at(-1)?.total;
  const valuationAvailable =
    valuedBalances != null && currentNetWorthValue != null;
  const currentNetWorth = currentNetWorthValue ?? 0;
  const balances = valuedBalances ?? new Map<string, number>();
  const emergencyFund = Array.from(repository.accounts.values()).reduce(
    (sum, account) =>
      accountLiquidity(account) === "cash" &&
      !isLiability(account.assetType) &&
      account.closedAt == null
        ? sum + Math.max(balances.get(account.id) ?? 0, 0)
        : sum,
    0,
  );
  const emergencyFundMonths =
    annualCurrentExpenditure != null && annualCurrentExpenditure > 0
      ? (emergencyFund * 12) / annualCurrentExpenditure
      : null;
  const liquidAssets = Array.from(repository.accounts.values()).reduce(
    (sum, account) => {
      if (
        account.closedAt != null ||
        isLiability(account.assetType) ||
        accountLiquidity(account) === "illiquid"
      ) {
        return sum;
      }
      return sum + Math.max(balances.get(account.id) ?? 0, 0);
    },
    0,
  );
  const monthsOfSpending = (balance: number): number | null =>
    annualCurrentExpenditure != null && annualCurrentExpenditure > 0
      ? (Math.max(balance, 0) * 12) / annualCurrentExpenditure
      : null;
  const startDate = asOfDate;
  const compensation = currentCompensation(
    repository,
    annualExpenditure,
    startDate,
  );
  let annualSavings = historicalAnnualSavings;
  let savingsRate = historicalSavingsRate;
  let takeHomeSavingsRate: number | null = null;
  if (compensation != null) {
    const annualPensionContributions =
      compensation.annualEmployeePensionContribution +
      compensation.annualEmployerPensionContribution;
    annualSavings =
      compensation.annualTakeHomeSavings + annualPensionContributions;
    const totalCurrentCompensation =
      compensation.annualTakeHomeIncome + annualPensionContributions;
    savingsRate = annualSavings / totalCurrentCompensation;
    takeHomeSavingsRate =
      compensation.annualTakeHomeSavings / compensation.annualTakeHomeIncome;
  }
  const expectedRealReturn = valuationAvailable
    ? expectedPortfolioRealReturn(
        repository,
        balances,
        currentNetWorth,
        startDate,
      )
    : null;
  const fiProjection =
    target != null &&
    target > 0 &&
    annualSavings != null &&
    expectedRealReturn != null &&
    valuationAvailable
      ? buildFiProjection({
          startDate,
          currentNetWorth,
          target,
          annualSavings,
          expectedRealReturn,
        })
      : { projection: [], projectedFiDate: null, yearsToFi: null };
  return {
    periods,
    reconciledAnnualExpenditure,
    reconciledAnnualCurrentExpenditure,
    representativeAnnualExpenditure: annualExpenditure,
    representativeAnnualCurrentExpenditure: annualCurrentExpenditure,
    spendingBasis: selectedSpending.basis,
    mortgageCashFlow,
    annualCashFlowWhileMortgage,
    annualExpenditureAfterMortgage,
    representativeAnnualSavings: annualSavings,
    savingsRate,
    takeHomeSavingsRate,
    currentCompensation: compensation,
    emergencyFund,
    emergencyFundMonths,
    runway: {
      cash: { balance: emergencyFund, months: emergencyFundMonths },
      liquid: {
        balance: liquidAssets,
        months: monthsOfSpending(liquidAssets),
      },
      total: {
        balance: currentNetWorth,
        months: monthsOfSpending(currentNetWorth),
      },
    },
    runwayForecast: buildRunwayForecast({
      repository,
      annualExpenditure,
      annualCurrentExpenditure,
      startDate,
    }),
    essentialOnlyRunwayForecast: buildEssentialOnlyRunwayForecast(
      repository,
      selectedSpending,
      startDate,
    ),
    target,
    progress:
      target == null || target <= 0 || !valuationAvailable
        ? null
        : Math.min(Math.max(currentNetWorth / target, 0), 1),
    expectedRealReturn,
    ...fiProjection,
  };
}
