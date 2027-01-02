import { addMonths, format, parseISO } from "date-fns";
import { Decimal, minorUnits, settle, sumAmounts } from "finance-money";
import { financialCapital, projectHousehold } from "finance-portfolio";
import {
  reconcilePayPeriod,
  savingAfterRepayments,
} from "finance-portfolio/ledger";
import {
  type Account,
  countsTowardsFi,
  effectiveExpectedReturn,
} from "./account";
import { realRate } from "./assetTrackerAnalytics";
import { DEFAULT_WITHDRAWAL_RATE } from "./assetTrackerData";
import { getNetWorthTimeSeries } from "./assetTrackerQueries";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { type CapitalFlow, capitalFlowKind } from "./capitalFlow";
import type { MortgageCashFlowSummary } from "./mortgage";
import { type PayWindow, payWindows } from "./payCycles";
import {
  convertAccountAmountAtDate,
  convertMoneyAtDate,
  latestValuedBalances,
} from "./portfolioValuation";
import {
  type ConvertedMortgageSchedule,
  portfolioMortgagePlan,
  type TrackedMortgage,
} from "./projectionMortgage";
import {
  type FundedFlow,
  fundedFlows,
  type HomeTransfer,
  homeFunding,
} from "./propertyFunding";
import {
  monthlyAmount,
  monthlyScale,
  pensionContributionAccounts,
  type RecurringFlow,
  recurringFlowReceivedMoney,
} from "./recurringFlow";
import {
  buildRunwayForecast,
  convertedCommitments,
  openingRunwayBalances,
  projectBalances,
  type RunwayForecastPoint,
  type RunwayScenarioPoint,
} from "./runwayForecast";
import {
  activeSpendingBaseline,
  type SpendingBaseline,
} from "./spendingBaseline";
import { observedSnapshots, transferLegs } from "./transfer";

const DAYS_PER_YEAR = 365.2425;
export const FI_PROJECTION_MAX_YEARS = 100;

export type PortfolioReconciliationPeriod = ReturnType<
  typeof reconcilePayPeriod
> & {
  startDate: string;
  endDate: string;
  payments?: {
    from?: string;
    through?: string;
    memberId: string;
    person: string;
    date: string;
    amount: number;
  }[];
  principalPayments?: CapitalFlow[];
  inferredFinancialSaving?: number;
  propertyFunding?: number;
  propertyTransfers?: HomeTransfer[];
  partialPayPeriod?: boolean;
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
  /** Dated payments for open mortgages in the plan currency. */
  mortgages: TrackedMortgage[];
  /** Converted schedules for every mortgage with usable terms. */
  mortgageSchedules?: ConvertedMortgageSchedule[];
  mortgagePaymentsInTodaysMoney?: MortgagePayment[];
  /** Signed, unsettled one-offs in the same base currency as the projection. */
  scheduledCashFlows?: readonly { date: string; amount: number }[];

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
  /** Date used to select and convert the active pay being replaced in job scenarios. */
  compensationDate?: string;
  /** Present when active recurring compensation replaces the historical savings basis. */
  currentCompensation: PortfolioCurrentCompensation | null;
  /** Positive balances in open accounts classified as cash. */
  emergencyFund: number;
  emergencyFundMonths: number | null;
  runway: FinancialRunway;
  runwayForecast: RunwayForecastPoint[];
  essentialOnlyRunwayForecast: RunwayForecastPoint[];
  target: number | null;
  /** Financial assets for the retained-home FI estimate, including identified pensions. */
  fiCapital?: number | null;
  fiAnnualSavings?: number | null;
  mortgageReserve?: number;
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
  target: number;
};

type MortgagePayment = { date: string; amount: number };
function mortgageAdjustedExpenditure(
  annualExpenditure: number | null,
  mortgage: MortgageCashFlowSummary | null,
  annualOtherPrincipal: number,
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
    annualCashFlowWhileMortgage: sumAmounts(
      annualExpenditureAfterMortgage,
      mortgage?.annualRequiredCashFlow ?? 0,
      annualOtherPrincipal,
    ),
    annualExpenditureAfterMortgage,
  };
}

function selectedMortgageAdjustedExpenditure(
  spending: SelectedSpending,
  mortgage: MortgageCashFlowSummary | null,
  annualOtherPrincipal: number,
): {
  annualCashFlowWhileMortgage: number | null;
  annualExpenditureAfterMortgage: number | null;
} {
  if (spending.baseline == null) {
    return mortgageAdjustedExpenditure(
      spending.annualExpenditure,
      mortgage,
      annualOtherPrincipal,
    );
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

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  return lower == null || upper == null ? null : (lower + upper) / 2;
}

// Shared accounts follow the household close. Personal accounts follow the
// same (from, through] interval as their owner's receipts.
function accountInterval(
  repository: AssetTrackerRepository,
  window: PayWindow,
  accountId: string,
) {
  const owner = repository.incomeContext?.ownership[accountId];
  const payment =
    owner?.kind === "personal"
      ? window.receipts.find((row) => row.memberId === owner.memberId)
      : undefined;
  return {
    from: payment?.from ?? window.opening.date,
    through: payment?.through ?? window.closing.date,
  };
}

function withinAccountPeriod(
  repository: AssetTrackerRepository,
  window: PayWindow,
  accountId: string,
  date: string,
) {
  const { from, through } = accountInterval(repository, window, accountId);
  return date > from && date <= through;
}

function tracksBalance(account: Account | undefined) {
  return account?.assetType === "cash" || account?.assetType === "debt";
}

// A transfer can be reflected in joint cash this month and personal cash
// next month. Remove the principal from each isolated leg, leaving any fee.
function splitTransferOffsets(
  repository: AssetTrackerRepository,
  window: PayWindow,
  covered: Set<string>,
  estimated: CapitalFlow[],
) {
  const offsets: CapitalFlow[] = [];
  for (const transfer of repository.transfers) {
    const legs = transferLegs(transfer);
    if (
      legs.length !== 2 ||
      !legs.every((leg) =>
        tracksBalance(repository.accounts.get(leg.accountId)),
      )
    )
      continue;
    const included = legs.filter((leg) =>
      withinAccountPeriod(repository, window, leg.accountId, leg.date),
    );
    const [leg] = included;
    if (included.length !== 1 || !leg || !covered.has(leg.accountId)) continue;
    const estimate = estimated.find((row) => row.accountId === leg.accountId);
    const date = estimate?.date ?? leg.date;
    if (date < leg.date) continue;
    const amount = convertAccountAmountAtDate(
      repository,
      leg.accountId,
      -leg.amount,
      date,
    );
    if (amount == null) return null;
    offsets.push({ accountId: leg.accountId, date, amount });
  }
  return offsets;
}

function observedSaving(
  repository: AssetTrackerRepository,
  account: Account,
  window: PayWindow,
): CapitalFlow | null | undefined {
  const { from, through } = accountInterval(repository, window, account.id);
  const latest = repository.snapshots.findLast(
    (r) => r.accountId === account.id && r.date <= through,
  );
  if (!latest || latest.date <= from) return undefined;
  const opening = repository.snapshots.findLast(
    (r) => r.accountId === account.id && r.date <= from,
  );
  if (!opening && account.createdAt <= from) return null;
  const amount = convertAccountAmountAtDate(
    repository,
    account.id,
    sumAmounts(latest.balance, -(opening?.balance ?? 0)),
    latest.date,
  );
  if (amount == null) return null;
  return {
    accountId: account.id,
    date: latest.date,
    amount,
    kind: "personalSaving",
  };
}

/** When one person records capital flows, another person's cash changes
 * still count. Use only cash and unsecured debt changes for accounts without
 * flows, so growth in a pension or property isn't labelled as retained pay. */
function monthlyRetention(
  repository: AssetTrackerRepository,
  window: PayWindow,
  flows: CapitalFlow[],
  withdrawals: CapitalFlow[],
) {
  const tracked = new Set(flows.map((f) => f.accountId));
  const estimated: CapitalFlow[] = [];
  for (const account of repository.accounts.values()) {
    if (tracked.has(account.id) || !tracksBalance(account)) continue;
    const saving = observedSaving(repository, account, window);
    if (saving === null) return null;
    if (saving) estimated.push(saving);
  }
  // When the source has neither a ledger entry nor a closing balance, the
  // transfer itself still establishes the withdrawal, never additional saving.
  const covered = new Set([
    ...tracked,
    ...estimated.map((row) => row.accountId),
  ]);
  const missing = withdrawals.filter((row) => !covered.has(row.accountId));
  if (!flows.length && !estimated.length) return null;
  const offsets = splitTransferOffsets(repository, window, covered, estimated);
  if (!offsets) return null;
  let source: PortfolioReconciliationPeriod["retainedIncomeSource"] =
    "recorded-flows";
  if (estimated.length) source = flows.length ? "mixed" : "balance-change";
  return {
    flows: [...flows, ...estimated, ...missing, ...offsets],
    source,
  } as const;
}

function hasTransferOnlyLedger(
  repository: AssetTrackerRepository,
  flows: CapitalFlow[],
) {
  const personal = flows.filter(
    (row) => capitalFlowKind(row) === "personalSaving",
  );
  if (personal.length === 1) {
    const flow = personal[0];
    return (
      flow?.amount === 0 &&
      repository.accounts.get(flow.accountId)?.assetType === "property"
    );
  }
  return (
    personal.length > 1 &&
    personal.every(
      (row) => repository.accounts.get(row.accountId)?.assetType === "cash",
    ) &&
    personal.reduce((sum, row) => sum + minorUnits(row.amount), 0) === 0
  );
}

function payWindowRetention(
  repository: AssetTrackerRepository,
  window: PayWindow,
  periodFlows: CapitalFlow[],
  funding: ReturnType<typeof homeFunding>,
) {
  // The source side may be part of a net contribution or an observed cash
  // movement. Include it once, even in a single person's pay window.
  return window.monthly ||
    funding.payments.length ||
    hasTransferOnlyLedger(repository, periodFlows)
    ? monthlyRetention(repository, window, periodFlows, funding.withdrawals)
    : { flows: periodFlows, source: "recorded-flows" as const };
}

// One monthly payment cycle allows a month-end ledger entry to follow a mid-month statement.
const MONTHLY_CYCLE_DAYS = 31;

function statementTotal(
  entries: CapitalFlow[],
  date: string,
  amountPennies: number,
) {
  const [entry] = entries;
  if (
    entries.length === 1 &&
    entry &&
    Math.abs(calendarDaysBetween(entry.date, date)) <= MONTHLY_CYCLE_DAYS &&
    minorUnits(entry.amount) === amountPennies
  )
    return entry;
}

function linkedMortgages(repository: AssetTrackerRepository) {
  return [...repository.accounts.values()].filter(
    (loan) =>
      loan.assetType === "mortgage" &&
      loan.linkedAccountId &&
      repository.accounts.get(loan.linkedAccountId)?.currency === loan.currency,
  );
}

// A sparse mortgage statement and its matching equity entry can fall on
// opposite sides of payday. Keep the change on the statement date for net
// worth, without assigning several months of principal to either paycheque.
function separateCumulativePrincipal(repository: AssetTrackerRepository) {
  const principal = repository.capitalFlows.filter(
    (f) => capitalFlowKind(f) === "debtPrincipal",
  );
  const matched = new Set<CapitalFlow>();
  const adjustments = linkedMortgages(repository).flatMap((loan) => {
    const reductions: CapitalFlow[] = [];
    const snapshots = repository.snapshots.filter(
      (s) => s.accountId === loan.id,
    );
    for (const [index, current] of snapshots.entries()) {
      const previous = snapshots[index - 1];
      if (
        !previous ||
        calendarDaysBetween(previous.date, current.date) <=
          2 * MONTHLY_CYCLE_DAYS
      )
        continue;
      const amount = minorUnits(
        new Decimal(current.balance).minus(previous.balance),
      );
      if (amount <= 0) continue;
      const entries = principal.filter(
        (f) =>
          !matched.has(f) &&
          (f.accountId === loan.linkedAccountId || f.accountId === loan.id) &&
          f.date > previous.date &&
          calendarDaysBetween(current.date, f.date) <= MONTHLY_CYCLE_DAYS,
      );
      if (!entries.length) {
        // With no dated principal payments the only evidence is the balance
        // reduction itself. It still spans the whole statement interval.
        reductions.push({
          accountId: loan.id,
          date: current.date,
          amount: amount / 100,
          kind: "debtPrincipal",
        });
        continue;
      }
      const entry = statementTotal(entries, current.date, amount);
      if (entry) {
        matched.add(entry);
        reductions.push({ ...entry, date: current.date });
      }
    }
    return reductions;
  });
  return {
    adjustments,
    flows: repository.capitalFlows.filter((f) => !matched.has(f)),
  };
}

function principalInWindow(
  repository: AssetTrackerRepository,
  adjustments: CapitalFlow[],
  startDate: string,
  endDate: string,
) {
  let cumulativePrincipal = 0;
  for (const row of adjustments) {
    if (row.date <= startDate || row.date > endDate) continue;
    const value = convertAccountAmountAtDate(
      repository,
      row.accountId,
      row.amount,
      row.date,
    );
    if (value == null) return null;
    cumulativePrincipal += value;
  }
  return cumulativePrincipal;
}

function convertReceipts(
  repository: AssetTrackerRepository,
  receipts: PayWindow["receipts"],
) {
  const payments = [];
  for (const row of receipts) {
    const amount = convertMoneyAtDate(repository, row, row.date);
    if (amount == null) return null;
    const memberId = row.memberId ?? "";
    const person = repository.incomeContext?.names.get(memberId) ?? "Household";
    payments.push({
      memberId,
      person,
      date: row.date,
      amount,
      from: row.from,
      through: row.through,
    });
  }
  return payments;
}

// A balance-only pay window reconciles total wealth. For FI, infer saving
// only from observed cash and unsecured debt, plus explicit contributions.
function inferredFinancialSaving(
  repository: AssetTrackerRepository,
  window: PayWindow,
  retained: readonly CapitalFlow[],
) {
  const flows = retained.length
    ? retained
    : monthlyRetention(repository, window, [], [])?.flows;
  const financial = flows?.filter((flow) => {
    const account = repository.accounts.get(flow.accountId);
    return (
      account &&
      countsTowardsFi(account) &&
      capitalFlowKind(flow) === "personalSaving"
    );
  });
  return financial?.length
    ? sumAmounts(...financial.map((flow) => flow.amount))
    : undefined;
}

function reconcileIncomePeriod(
  repository: AssetTrackerRepository,
  window: PayWindow,
  adjustments: CapitalFlow[],
  flows: FundedFlow[],
): PortfolioReconciliationPeriod | null {
  const { opening, closing, receipts } = window;
  if (opening.total == null || closing.total == null) return null;
  const startDate = opening.date;
  const endDate = closing.date;
  const days = calendarDaysBetween(startDate, endDate);
  if (!Number.isFinite(days) || days <= 0) return null;
  const payments = convertReceipts(repository, receipts);
  if (!payments) return null;
  const incomeAmount = settle(
    sumAmounts(...payments.map((payment) => payment.amount)),
  );

  const nativePeriodFlows = flows.filter((flow) =>
    withinAccountPeriod(
      repository,
      window,
      flow.deposit?.fromAccountId ?? flow.accountId,
      flow.date,
    ),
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
  const cumulativePrincipal = principalInWindow(
    repository,
    adjustments,
    startDate,
    endDate,
  );
  if (cumulativePrincipal == null) return null;
  const funding = homeFunding(repository, periodFlows);
  const retainedIncome = payWindowRetention(
    repository,
    window,
    periodFlows,
    funding,
  );
  if (!retainedIncome) return null;
  const period = reconcilePayPeriod(
    {
      openingNetWorth: opening.total,
      closingNetWorth: closing.total,
      income: incomeAmount,
      ...(cumulativePrincipal ? { cumulativePrincipal } : {}),
    },
    retainedIncome.flows.map((flow) => ({
      kind: capitalFlowKind(flow),
      amount: flow.amount,
    })),
    retainedIncome.source,
  );
  const { expenditure, currentExpenditure } = period;
  const principalPayments = retainedIncome.flows.filter(
    (flow) => capitalFlowKind(flow) === "debtPrincipal",
  );
  return {
    startDate,
    endDate,
    ...(window.monthly ? { payments } : {}),
    ...(window.openingIsPayday === false && days < 7
      ? { partialPayPeriod: true }
      : {}),
    ...period,
    ...(period.retainedIncomeSource === "recorded-flows"
      ? {}
      : {
          inferredFinancialSaving: inferredFinancialSaving(
            repository,
            window,
            retainedIncome.flows,
          ),
        }),
    ...(principalPayments.length ? { principalPayments } : {}),
    propertyFunding: funding.unmatched,
    propertyTransfers: funding.payments,
    days,
    annualizedExpenditure: (expenditure * DAYS_PER_YEAR) / days,
    annualizedCurrentExpenditure: (currentExpenditure * DAYS_PER_YEAR) / days,
  };
}

export function reconcilePortfolio(
  repository: AssetTrackerRepository,
): PortfolioReconciliationPeriod[] {
  // Derived snapshots still affect net worth and retention, but cannot
  // establish that a salary has been observed in the closing balance.
  const snapshots = observedSnapshots(
    repository.snapshots,
    repository.transfers,
  );
  const snapshotDates = new Set(snapshots.map((row) => row.date));
  const netWorth = getNetWorthTimeSeries(repository).filter((point) =>
    snapshotDates.has(point.date),
  );
  const { adjustments, flows } = separateCumulativePrincipal(repository);
  const funded = fundedFlows(repository, flows);
  return payWindows({ ...repository, snapshots }, netWorth).flatMap(
    (window) => {
      const period = reconcileIncomePeriod(
        repository,
        window,
        adjustments,
        funded,
      );
      return period == null ? [] : [period];
    },
  );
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

// Use the same converted, pay-period flows as current spending. Only replace
// principal for loans actually covered by the mortgage cash-flow summary.
function annualUnscheduledPrincipal(
  periods: readonly PortfolioReconciliationPeriod[],
  scheduledAccounts: ReadonlySet<string>,
) {
  if (!scheduledAccounts.size) return 0;
  return (
    medianAnnualizedRecentPeriods(periods, ({ principalPayments = [] }) =>
      sumAmounts(
        ...principalPayments
          .filter((flow) => !scheduledAccounts.has(flow.accountId))
          .map((flow) => flow.amount),
      ),
    ) ?? 0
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

/** Multi-month principal belongs in net worth, outside the pay-period saving rate. */
export function representativeAnnualSavings(
  periods: readonly PortfolioReconciliationPeriod[],
): number | null {
  return median(
    periods
      .map(
        ({ personalCapitalFlow, externalCapitalFlow, days }) =>
          (sumAmounts(personalCapitalFlow, externalCapitalFlow) *
            DAYS_PER_YEAR) /
          days,
      )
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
  return baseAmount * monthlyScale(flow) * 12;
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

function fiEligibleAccount(
  account: Account,
  pensions: ReadonlySet<string>,
): boolean {
  return (
    account.closedAt == null &&
    countsTowardsFi(account, pensions.has(account.id))
  );
}

export function financialIndependenceAccountIds(
  repository: AssetTrackerRepository,
  date: string,
): string[] {
  const pensions = pensionContributionAccounts(repository.recurringFlows, date);
  return Array.from(repository.accounts.values())
    .filter((account) => fiEligibleAccount(account, pensions))
    .map(({ id }) => id);
}

export function projectedFiCapital(
  point: Pick<RunwayScenarioPoint, "accountBalances" | "shortfallDebt">,
  accountIds: readonly string[],
): number {
  return financialCapital(
    point.accountBalances,
    accountIds,
    point.shortfallDebt,
  );
}

function fiOpeningAssets(
  repository: AssetTrackerRepository,
  balances: ReadonlyMap<string, number>,
  asOfDate: string,
) {
  const pensions = pensionContributionAccounts(
    repository.recurringFlows,
    asOfDate,
  );
  let balance = 0;
  let annualChange = 0;
  for (const account of repository.accounts.values()) {
    if (!fiEligibleAccount(account, pensions)) continue;
    const amount = balances.get(account.id) ?? 0;
    balance += amount;
    annualChange += amount * effectiveExpectedReturn(account, asOfDate);
  }
  const nominal = balance === 0 ? 0 : annualChange / balance;
  const realReturn = realRate(
    nominal,
    repository.settings.expectedAnnualInflation,
  );
  return {
    balance,
    realReturn:
      Number.isFinite(realReturn) && realReturn > -1 ? realReturn : null,
  };
}

function fiAnnualSaving(
  periods: readonly PortfolioReconciliationPeriod[],
  compensation: PortfolioCurrentCompensation | null,
  annualCashNeed: number | null,
): number | null {
  if (compensation != null && annualCashNeed != null) {
    return (
      compensation.annualTakeHomeIncome -
      annualCashNeed +
      compensation.annualEmployeePensionContribution +
      compensation.annualEmployerPensionContribution
    );
  }
  const recorded = periods.filter(
    (p) => p.retainedIncomeSource === "recorded-flows",
  );
  const annual = recorded.length
    ? recorded.map((p) => (savingAfterRepayments(p) * DAYS_PER_YEAR) / p.days)
    : periods.flatMap((p) =>
        p.inferredFinancialSaving == null
          ? []
          : [(p.inferredFinancialSaving * DAYS_PER_YEAR) / p.days],
      );
  return median(annual.slice(-RECENT_PERIOD_COUNT));
}

type FiInput = {
  startDate: string;
  currentNetWorth: number;
  target: number;
  annualSavings: number;
  expectedRealReturn: number;
  payments: readonly MortgagePayment[];
  mortgageReserve: number;
  throughDate?: string;
  /** Live compensation uses the same account forecast as Job moves. */
  household?: {
    repository: AssetTrackerRepository;
    openingBalances?: ReadonlyMap<string, number>;
    annualExpenditure: number;
  };
  scheduled?: readonly { date: string; amount: number }[];
};
function fiSchedule(input: FiInput) {
  const start = parseISO(input.startDate);
  const longTermTarget = input.target - input.mortgageReserve;
  const horizon = FI_PROJECTION_MAX_YEARS * 12;
  const dates: string[] = [];
  const targets: number[] = [];
  const periods = [];
  let next = 0,
    remaining = input.mortgageReserve;
  for (let i = 1; i <= horizon; i++) {
    const date = format(addMonths(start, i), "yyyy-MM-dd");
    if (input.throughDate && date > input.throughDate) break;
    let due = 0;
    while (
      next < input.payments.length &&
      (input.payments[next]?.date ?? "") <= date
    ) {
      due += input.payments[next++]?.amount ?? 0;
    }
    remaining = next === input.payments.length ? 0 : remaining - due;
    targets.push(longTermTarget + remaining);
    const previous = dates.at(-1) ?? input.startDate;
    const scheduled =
      input.scheduled?.reduce(
        (n, f) => (f.date > previous && f.date <= date ? n + f.amount : n),
        0,
      ) ?? 0;
    dates.push(date);
    periods.push({
      date,
      flows: [
        {
          date,
          label: "Net saving",
          amount: input.annualSavings / 12 + scheduled,
        },
      ],
      spending: due,
    });
  }
  return { periods, dates, targets };
}
function fiBalances(
  input: FiInput,
  { dates, periods }: ReturnType<typeof fiSchedule>,
) {
  const ids = input.household
    ? financialIndependenceAccountIds(
        input.household.repository,
        input.startDate,
      )
    : [];
  const live = input.household
    ? projectBalances({
        ...input.household,
        startDate: input.startDate,
        months: dates.length,
        shortfallBorrowingRate: 0,
        includePlannedExpenditures: true,
      })
    : null;
  if (live && !live.length) return [];
  return live
    ? live.map((row) =>
        projectedFiCapital(
          { ...row, shortfallDebt: row.balances.shortfallDebt },
          ids,
        ),
      )
    : projectHousehold({
        startDate: input.startDate,
        endDate: dates.at(-1) ?? input.startDate,
        retirementDate: input.startDate,
        accounts: [
          {
            id: "portfolio",
            name: "Financial assets",
            kind: "cash",
            balance: input.currentNetWorth,
            annualRealReturn: input.expectedRealReturn,
            accessibleFrom: input.startDate,
            taxRate: 0,
            feeRate: 0,
          },
        ],
        withdrawalOrder: ["portfolio"],
        shortfallBorrowingRate: 0,
        annualSpending: 0,
        annualInflation: 0,
        withdrawalRate: 0,
        flows: [],
        work: [],
        periods,
      }).map((row) => row.netWorth);
}
export function buildFiProjection(input: FiInput): {
  projection: PortfolioFiProjectionPoint[];
  projectedFiDate: string | null;
  yearsToFi: number | null;
} {
  const projection: PortfolioFiProjectionPoint[] = [
    {
      date: input.startDate,
      projected: input.currentNetWorth,
      target: input.target,
    },
  ];
  const schedule = fiSchedule(input);
  const { dates, targets } = schedule;
  const lastPayment = (input.scheduled ?? []).reduce(
    (last, flow) => (flow.amount < 0 && flow.date > last ? flow.date : last),
    input.payments.at(-1)?.date ?? input.startDate,
  );
  const balances = fiBalances(input, schedule);
  if (!balances.length)
    return { projection: [], projectedFiDate: null, yearsToFi: null };
  for (const [i, date] of dates.entries()) {
    const balance = balances[i + 1],
      target = targets[i];
    if (balance == null || target == null) break;
    projection.push({
      date,
      projected: settle(balance),
      target,
    });
  }
  // Income can end after a crossing. Check the entire path before trimming
  // the chart, even when there are no more scheduled bills.
  const firstFunded =
    1 + projection.findLastIndex((p) => p.projected < p.target);
  const projectedFiDate = projection[firstFunded]?.date ?? null;
  const yearsToFi = projectedFiDate ? firstFunded / 12 : null;
  // With negative returns, later savings may still be needed to coast to a
  // chosen retirement date. Keep the actual account forecast for that search.
  if (!input.throughDate && input.expectedRealReturn >= 0 && projectedFiDate) {
    const end = projection.findIndex(
      (p, i) => i >= firstFunded && p.date >= lastPayment,
    );
    if (end >= 0) projection.length = end + 1;
  }
  return { projection, projectedFiDate, yearsToFi };
}

type FiBasis = Pick<
  PortfolioFinancialIndependence,
  | "target"
  | "fiCapital"
  | "fiAnnualSavings"
  | "expectedRealReturn"
  | "currentCompensation"
  | "mortgageCashFlow"
  | "mortgagePaymentsInTodaysMoney"
  | "mortgageReserve"
  | "scheduledCashFlows"
  | "annualCashFlowWhileMortgage"
  | "annualExpenditureAfterMortgage"
>;

export type FiChange =
  | { kind: "spending"; monthly: number }
  | { kind: "balance"; accountId: string; amount: number };

function fiStartingPosition(
  repository: AssetTrackerRepository,
  startDate: string,
  basis: FiBasis,
  change?: FiChange,
) {
  const openingBalances =
    change?.kind === "balance" ? latestValuedBalances(repository) : undefined;
  if (change?.kind === "balance" && openingBalances?.has(change.accountId)) {
    openingBalances.set(change.accountId, change.amount);
  }
  const opening = openingBalances
    ? fiOpeningAssets(repository, openingBalances, startDate)
    : null;
  const capital = opening ? opening.balance : basis.fiCapital;
  const growth = opening ? opening.realReturn : basis.expectedRealReturn;
  return { openingBalances, capital, growth };
}

// A correction changes the opening position or future spending only. Rewriting
// historical snapshots here would also change inferred past saving and spending.
export function projectFiPath(
  repository: AssetTrackerRepository,
  startDate: string,
  basis: FiBasis,
  change?: FiChange,
) {
  const { openingBalances, capital, growth } = fiStartingPosition(
    repository,
    startDate,
    basis,
    change,
  );
  const spendingChange = change?.kind === "spending" ? change.monthly * 12 : 0;
  const rate = repository.settings.withdrawalRate ?? DEFAULT_WITHDRAWAL_RATE;
  const target =
    basis.target == null ? null : basis.target + spendingChange / rate;
  const mortgage = basis.mortgageCashFlow;
  const spending = mortgage
    ? basis.annualExpenditureAfterMortgage
    : basis.annualCashFlowWhileMortgage;
  if (
    target == null ||
    target <= 0 ||
    capital == null ||
    growth == null ||
    basis.fiAnnualSavings == null ||
    spending == null ||
    spending + spendingChange < 0
  )
    return { projection: [], projectedFiDate: null, yearsToFi: null };
  return buildFiProjection({
    startDate,
    currentNetWorth: capital,
    target,
    expectedRealReturn: growth,
    annualSavings:
      basis.fiAnnualSavings -
      spendingChange +
      (mortgage?.annualRequiredCashFlow ?? 0),
    payments: basis.mortgagePaymentsInTodaysMoney ?? [],
    mortgageReserve: basis.mortgageReserve ?? 0,
    scheduled: basis.scheduledCashFlows,
    household: basis.currentCompensation
      ? {
          repository,
          openingBalances: openingBalances ?? undefined,
          annualExpenditure:
            spending + spendingChange + (mortgage?.annualEconomicCost ?? 0),
        }
      : undefined,
  });
}

function portfolioFiEstimate(input: {
  repository: AssetTrackerRepository;
  balances: ReadonlyMap<string, number>;
  valuationAvailable: boolean;
  startDate: string;
  annualCashNeed: number | null;
  compensation: PortfolioCurrentCompensation | null;
  periods: readonly PortfolioReconciliationPeriod[];
  mortgagePlan: ReturnType<typeof portfolioMortgagePlan>;
  longTermSpending: number | null;
  withdrawalRate: number;
}) {
  const {
    repository,
    balances,
    valuationAvailable,
    startDate,
    annualCashNeed,
    compensation,
    periods,
    mortgagePlan,
    longTermSpending,
    withdrawalRate,
  } = input;
  const openingAssets = valuationAvailable
    ? fiOpeningAssets(repository, balances, startDate)
    : null;
  const expectedRealReturn = openingAssets?.realReturn ?? null;
  const fiCapital = openingAssets?.balance ?? null;

  const fiAnnualSavings = fiAnnualSaving(periods, compensation, annualCashNeed);
  const mortgageReserve =
    mortgagePlan.payments.reduce((sum, { amount }) => sum + amount, 0) ?? 0;
  const target =
    longTermSpending == null ||
    !Number.isFinite(withdrawalRate) ||
    withdrawalRate <= 0 ||
    withdrawalRate > 1
      ? null
      : longTermSpending / withdrawalRate + mortgageReserve;
  const progress =
    target != null && target > 0 && fiCapital != null
      ? Math.min(Math.max(fiCapital / target, 0), 1)
      : null;
  return {
    target,
    mortgageReserve,
    scheduledCashFlows: convertedCommitments(repository, startDate),
    progress,
    fiCapital,
    fiAnnualSavings,
    expectedRealReturn,
  };
}

function cachedForecast<T>(calculate: () => T) {
  let value: T | undefined;
  return () => {
    value ??= calculate();
    return value;
  };
}

export function getPortfolioFinancialIndependence(
  repository: AssetTrackerRepository,
  asOfDate: string,
  runwayStartDate = asOfDate,
): PortfolioFinancialIndependence {
  // Forecasts can start later than the valuation without replacing observed balances.
  const runwayDate = runwayStartDate < asOfDate ? asOfDate : runwayStartDate;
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
  const mortgagePlan = portfolioMortgagePlan(repository, asOfDate);
  const mortgageCashFlow = mortgagePlan.mortgageCashFlow;
  const { annualCashFlowWhileMortgage, annualExpenditureAfterMortgage } =
    selectedMortgageAdjustedExpenditure(
      selectedSpending,
      mortgageCashFlow,
      annualUnscheduledPrincipal(
        periods,
        mortgagePlan.scheduledPrincipalAccounts,
      ),
    );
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
  const valuedBalances = latestValuedBalances(repository);
  const currentNetWorthValue = getNetWorthTimeSeries(repository).at(-1)?.total;
  const valuationAvailable =
    valuedBalances != null && currentNetWorthValue != null;
  const currentNetWorth = currentNetWorthValue ?? 0;
  const balances = valuedBalances ?? new Map<string, number>();
  const { cashBalance: emergencyFund, liquidBalance: liquidAssets } =
    openingRunwayBalances(repository, balances, asOfDate);
  const emergencyFundMonths =
    annualCurrentExpenditure != null && annualCurrentExpenditure > 0
      ? (emergencyFund * 12) / annualCurrentExpenditure
      : null;
  const monthsOfSpending = (balance: number): number | null =>
    annualCurrentExpenditure != null && annualCurrentExpenditure > 0
      ? (Math.max(balance, 0) * 12) / annualCurrentExpenditure
      : null;
  const startDate = asOfDate;
  const compensation = currentCompensation(
    repository,
    annualExpenditure,
    runwayDate,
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
  const fiProjection = portfolioFiEstimate({
    repository,
    balances,
    valuationAvailable,
    startDate,
    periods,
    compensation,
    annualCashNeed:
      mortgageCashFlow == null
        ? annualCurrentExpenditure
        : annualCashFlowWhileMortgage,
    mortgagePlan,
    longTermSpending:
      mortgageCashFlow == null
        ? annualCashFlowWhileMortgage
        : annualExpenditureAfterMortgage,
    withdrawalRate,
  });
  const basis = {
    periods,
    reconciledAnnualExpenditure,
    reconciledAnnualCurrentExpenditure,
    representativeAnnualExpenditure: annualExpenditure,
    representativeAnnualCurrentExpenditure: annualCurrentExpenditure,
    spendingBasis: selectedSpending.basis,
    mortgageCashFlow,
    mortgages: mortgagePlan.mortgages,
    mortgageSchedules: mortgagePlan.mortgageSchedules,
    mortgagePaymentsInTodaysMoney: mortgagePlan.payments,
    annualCashFlowWhileMortgage,
    annualExpenditureAfterMortgage,
    representativeAnnualSavings: annualSavings,
    savingsRate,
    takeHomeSavingsRate,
    currentCompensation: compensation,
    compensationDate: runwayDate,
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
    ...fiProjection,
  };
  // Most screens only read current balances. Share each expensive path on
  // demand within this valuation, never between households or edits.
  const projection = cachedForecast(() =>
    projectFiPath(repository, startDate, basis),
  );
  const runway = cachedForecast(() =>
    buildRunwayForecast({
      repository,
      annualExpenditure,
      annualCurrentExpenditure,
      startDate: runwayDate,
    }),
  );
  const essentials = cachedForecast(() =>
    buildEssentialOnlyRunwayForecast(repository, selectedSpending, runwayDate),
  );
  return {
    ...basis,
    get runwayForecast() {
      return runway();
    },
    get essentialOnlyRunwayForecast() {
      return essentials();
    },
    get projection() {
      return projection().projection;
    },
    get projectedFiDate() {
      return projection().projectedFiDate;
    },
    get yearsToFi() {
      return projection().yearsToFi;
    },
  };
}
