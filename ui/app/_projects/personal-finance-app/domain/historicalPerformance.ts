import {
  adjustForInflation,
  InflationDataError,
} from "finance-inflation-indices";
import { latestOnsInflationRelease } from "finance-inflation-indices/dataset";
import {
  annualizeHistoricalReturn,
  computeLinkedModifiedDietz,
  type ExternalFlow,
  type LinkedReturnPoint,
} from "finance-portfolio/returns";
import { type Account, type AssetType, isLiability } from "./account";
import { buildBalanceEstimateSeries } from "./assetTrackerAnalytics";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { capitalFlowKind } from "./capitalFlow";
import {
  convertAccountAmountAtDate,
  valueAccountAtDate,
} from "./portfolioValuation";
import { transferAmountFrom, transferAmountTo } from "./transfer";
import { effectiveObservations, observationAgeDays } from "./valuation";

const CHECKPOINT_MAX_AGE_DAYS = 31;
export type PerformanceGroup =
  | "financial"
  | Exclude<AssetType, "mortgage" | "debt">;

export type PerformanceSeries = {
  group: PerformanceGroup;
  accountCount: number;
  excludedAccountCount: number;
  points: LinkedReturnPoint[];
  balances: { date: string; balance: number }[];
  externalFlows: ExternalFlow[];
  accountIds: string[];
  includesEstimatedCashInterest: boolean;
};

export function observedPounds(
  amount: number,
  sourceDate: string,
  referenceDate: string,
  currency: string,
  release = latestOnsInflationRelease("CPIH"),
): number | null {
  if (release == null || currency !== "GBP") return null;
  try {
    return adjustForInflation(release, {
      amount,
      sourceDate,
      referenceDate,
      currency,
    }).amount;
  } catch (error) {
    if (error instanceof InflationDataError) return null;
    throw error;
  }
}

export function summarizePerformance(
  points: readonly LinkedReturnPoint[],
  currency: string,
) {
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last || first === last) return null;
  const nominal = annualizeHistoricalReturn(
    last.totalReturn,
    first.date,
    last.date,
  );
  const inflationFactor = observedPounds(1, first.date, last.date, currency);
  const realTotal =
    inflationFactor == null
      ? null
      : (1 + last.totalReturn) / inflationFactor - 1;
  const real =
    realTotal != null && nominal != null
      ? annualizeHistoricalReturn(realTotal, first.date, last.date)
      : realTotal;
  return {
    start: first.date,
    end: last.date,
    nominal: nominal ?? last.totalReturn,
    real,
    annualized: nominal != null,
  };
}

type AccountSeries = {
  account: Account;
  dates: string[];
  markedToMarket: boolean;
};

function accountObservations(
  repository: AssetTrackerRepository,
  account: Account,
): AccountSeries {
  const snapshots = repository.snapshots
    .filter(({ accountId }) => accountId === account.id)
    .map(({ date }) => date);
  const holdings = effectiveObservations(
    repository.holdingObservations.filter(
      ({ accountId }) => accountId === account.id,
    ),
  );
  const firstHolding = new Map<string, string>();
  for (const { instrumentId, validAt } of holdings) {
    if (validAt < (firstHolding.get(instrumentId) ?? "9999-12-31"))
      firstHolding.set(instrumentId, validAt);
  }
  const priceDates = effectiveObservations(
    repository.priceObservations.filter(({ instrumentId }) =>
      firstHolding.has(instrumentId),
    ),
  )
    .filter(
      ({ instrumentId, validAt }) =>
        validAt >= (firstHolding.get(instrumentId) ?? validAt),
    )
    .map(({ validAt }) => validAt);
  const observations = [
    ...snapshots,
    ...holdings.map(({ validAt }) => validAt),
    ...priceDates,
  ];
  const dates = [...new Set(observations)]
    .filter((date) => !account.closedAt || date <= account.closedAt)
    .sort((a, b) => a.localeCompare(b));
  return { account, dates, markedToMarket: holdings.length > 0 };
}

type AccountFlow = ExternalFlow & { accountId: string };

function scopedTransferLegs(
  transfer: AssetTrackerRepository["transfers"][number],
  ids: ReadonlySet<string>,
): AccountFlow[] {
  const { date, fromAccountId, toAccountId } = transfer;
  const legs: AccountFlow[] = [];
  if (fromAccountId != null && ids.has(fromAccountId)) {
    legs.push({
      accountId: fromAccountId,
      date,
      amount: -transferAmountFrom(transfer),
    });
  }
  if (toAccountId != null && ids.has(toAccountId)) {
    legs.push({
      accountId: toAccountId,
      date,
      amount: transferAmountTo(transfer),
    });
  }
  return legs;
}

function portfolioBoundaryFlows(
  repository: AssetTrackerRepository,
  accounts: readonly AccountSeries[],
) {
  const datesByAccount = new Map(
    accounts.map(({ account, dates }) => [account.id, dates]),
  );
  const ids = new Set(datesByAccount.keys());
  const ledgerAdjustments = new Map<string, AccountFlow>();
  const ledger = repository.capitalFlows.filter(
    (flow) =>
      ids.has(flow.accountId) && capitalFlowKind(flow) !== "debtPrincipal",
  );
  const periodKey = ({ accountId, date }: AccountFlow) => {
    const close =
      datesByAccount.get(accountId)?.find((value) => value >= date) ?? date;
    return JSON.stringify([accountId, close]);
  };
  for (const flow of ledger) {
    const key = periodKey(flow);
    const previous = ledgerAdjustments.get(key);
    if (previous == null || previous.date < flow.date) {
      ledgerAdjustments.set(key, {
        accountId: flow.accountId,
        date: flow.date,
        amount: 0,
      });
    }
  }
  const boundary: AccountFlow[] = [];
  const transfers: AccountFlow[] = [];
  for (const transfer of repository.transfers) {
    const legs = scopedTransferLegs(transfer, ids);
    transfers.push(...legs);
    if (legs.length === 1) boundary.push(...legs);
    for (const leg of legs) {
      const entry = ledgerAdjustments.get(periodKey(leg));
      // Imported net capital already includes movements within its valuation
      // period. Keep the known transfer timing and remove the duplicate amount
      // at the ledger's date. Transfers inside this scope still net to zero.
      if (entry) entry.amount -= leg.amount;
    }
  }
  const adjustedLedger = [...ledger, ...ledgerAdjustments.values()];
  return {
    boundary: [...boundary, ...adjustedLedger],
    movements: [...transfers, ...adjustedLedger],
  };
}

function estimateCashHistory(
  repository: AssetTrackerRepository,
  account: Account,
  opening: string,
  movements: readonly AccountFlow[],
  dates: string[],
) {
  const points = buildBalanceEstimateSeries(
    account,
    repository.snapshots.filter(({ accountId }) => accountId === account.id),
    movements.filter(
      ({ accountId, date }) => accountId === account.id && date > opening,
    ),
    dates,
  );
  return {
    balances: new Map(points.map(({ date, estimated }) => [date, estimated])),
    // The difference between actual and rate-based balances is an inferred
    // deposit or withdrawal at the end of the valuation interval.
    inferredFlows: points.flatMap(({ date, actual, expected }) =>
      actual != null && date > opening
        ? [{ accountId: account.id, date, amount: actual - expected }]
        : [],
    ),
  };
}

function checkpointBalance(
  repository: AssetTrackerRepository,
  accounts: readonly AccountSeries[],
  flows: readonly AccountFlow[],
  cashHistories: ReadonlyMap<string, ReturnType<typeof estimateCashHistory>>,
  date: string,
): number | null {
  let balance = 0;
  for (const { account, dates, markedToMarket } of accounts) {
    if (account.closedAt != null && account.closedAt < date) continue;
    const observedOn = dates.findLast((candidate) => candidate <= date);
    if (
      observedOn == null ||
      observationAgeDays(observedOn, date) > CHECKPOINT_MAX_AGE_DAYS
    )
      return null;
    const cashBalance = cashHistories.get(account.id)?.balances.get(date);
    if (
      cashBalance == null &&
      !markedToMarket &&
      flows.some(
        (flow) =>
          flow.amount !== 0 &&
          flow.accountId === account.id &&
          flow.date > observedOn &&
          flow.date <= date,
      )
    )
      return null;
    const value =
      cashBalance == null
        ? valueAccountAtDate(repository, account, date).value
        : convertAccountAmountAtDate(repository, account.id, cashBalance, date);
    if (value == null) return null;
    balance += value;
  }
  return balance;
}

function performanceForGroup(
  repository: AssetTrackerRepository,
  group: PerformanceGroup,
  candidates: readonly AccountSeries[],
): PerformanceSeries {
  const accounts = candidates.filter(
    ({ dates }) => dates[0]?.slice(0, 7) !== dates.at(-1)?.slice(0, 7),
  );
  const { boundary, movements } = portfolioBoundaryFlows(repository, accounts);
  const closingDates = accounts.flatMap(({ account }) =>
    account.closedAt ? [account.closedAt] : [],
  );
  const dates = [
    ...new Set([...accounts.flatMap(({ dates }) => dates), ...closingDates]),
  ].sort((a, b) => a.localeCompare(b));
  const cashHistories = new Map(
    accounts.flatMap(({ account, dates: [opening], markedToMarket }) =>
      account.assetType === "cash" && !markedToMarket && opening != null
        ? [
            [
              account.id,
              estimateCashHistory(
                repository,
                account,
                opening,
                movements,
                dates,
              ),
            ] as const,
          ]
        : [],
    ),
  );
  const monthEndBalances = new Map<string, { date: string; balance: number }>();
  for (const date of dates) {
    const balance = checkpointBalance(
      repository,
      accounts,
      movements,
      cashHistories,
      date,
    );
    if (balance != null)
      monthEndBalances.set(date.slice(0, 7), { date, balance });
  }
  const balances = [...monthEndBalances.values()];
  const start = balances.find(({ balance }) => balance > 0)?.date;
  const end = balances.at(-1)?.date;
  const inferredCashFlows = [...cashHistories.values()].flatMap(
    ({ inferredFlows }) => inferredFlows,
  );
  const flows = [...boundary, ...inferredCashFlows]
    .filter(
      ({ date, amount }) =>
        amount !== 0 &&
        start != null &&
        end != null &&
        date > start &&
        date <= end,
    )
    .map(({ accountId, date, amount }) => ({
      date,
      amount: convertAccountAmountAtDate(repository, accountId, amount, date),
    }));
  const externalFlows = flows.flatMap(({ date, amount }) =>
    amount == null ? [] : [{ date, amount }],
  );
  const points = flows.some(({ amount }) => amount == null)
    ? []
    : computeLinkedModifiedDietz(
        balances.filter(({ date }) => start != null && date >= start),
        externalFlows,
      );
  return {
    group,
    accountCount: accounts.length,
    excludedAccountCount: candidates.length - accounts.length,
    points,
    balances,
    externalFlows,
    accountIds: accounts.map(({ account }) => account.id),
    includesEstimatedCashInterest: cashHistories.size > 0,
  };
}

export function getInvestmentPerformance(
  repository: AssetTrackerRepository,
): PerformanceSeries[] {
  const candidates = Array.from(repository.accounts.values())
    .filter(({ assetType }) => !isLiability(assetType))
    .map((account) => accountObservations(repository, account));
  // Property has its own row. The financial portfolio includes cash and all
  // other financial assets, including accounts with restricted access.
  const groups: PerformanceGroup[] = [
    "financial",
    "cash",
    "stocks",
    "bonds",
    "reits",
    "crypto",
    "property",
  ];
  return groups.flatMap((group) => {
    const accounts = candidates.filter(({ account }) =>
      group === "financial"
        ? account.assetType !== "property"
        : account.assetType === group,
    );
    return accounts.length === 0
      ? []
      : [performanceForGroup(repository, group, accounts)];
  });
}
