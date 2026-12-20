import {
  adjustForInflation,
  InflationDataError,
} from "finance-inflation-indices";
import { latestOnsInflationRelease } from "finance-inflation-indices/dataset";
import { settle, sumAmounts } from "finance-money";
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
import {
  transferAmountFrom,
  transferAmountTo,
  transferFeeAmount,
} from "./transfer";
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

type AccountFlow = ExternalFlow & { accountId: string; fee?: number };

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
      fee: transferFeeAmount(transfer),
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

type ContributionDay = {
  balance?: number;
  contribution?: number;
  transfer?: number;
  fees: number;
};

function contributionDays(
  repository: AssetTrackerRepository,
  accountId: string,
  transfers: readonly AccountFlow[],
) {
  const days = new Map<string, ContributionDay>();
  function day(date: string) {
    const entry = days.get(date) ?? { fees: 0 };
    days.set(date, entry);
    return entry;
  }
  for (const flow of repository.capitalFlows) {
    if (
      flow.accountId !== accountId ||
      capitalFlowKind(flow) === "debtPrincipal"
    )
      continue;
    const entry = day(flow.date);
    entry.contribution = sumAmounts(entry.contribution ?? 0, flow.amount);
  }
  if (!days.size) return [];
  for (const snapshot of repository.snapshots) {
    if (snapshot.accountId === accountId)
      day(snapshot.date).balance = snapshot.balance;
  }
  for (const leg of transfers) {
    if (leg.accountId !== accountId) continue;
    const entry = day(leg.date);
    entry.transfer = sumAmounts(entry.transfer ?? 0, leg.amount);
    entry.fees = sumAmounts(entry.fees, leg.fee ?? 0);
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b));
}

function remainingContributions(
  repository: AssetTrackerRepository,
  accountId: string,
  transfers: readonly AccountFlow[],
): AccountFlow[] {
  const result: AccountFlow[] = [];
  let previousBalance = 0;
  let transferred = 0;
  for (const [
    date,
    { balance, contribution, transfer, fees },
  ] of contributionDays(repository, accountId, transfers)) {
    transferred = sumAmounts(transferred, transfer ?? 0);
    // Snapshots have no origin flag. applyRecordTransfer writes the previous
    // balance plus the day's signed transfers less fees. That derived balance
    // (and any market prices) must not close an imported contribution period.
    const derived =
      transfer != null &&
      balance != null &&
      settle(sumAmounts(previousBalance, transfer, -fees)) === settle(balance);
    if (contribution != null) {
      const amount = sumAmounts(contribution, -transferred);
      if (amount !== 0) result.push({ accountId, date, amount });
    }
    if (contribution != null || (balance != null && !derived)) transferred = 0;
    if (balance != null) previousBalance = balance;
  }
  return result;
}

function portfolioBoundaryFlows(
  repository: AssetTrackerRepository,
  accounts: readonly AccountSeries[],
) {
  const ids = new Set(accounts.map(({ account }) => account.id));
  const boundary: AccountFlow[] = [];
  const transfers: AccountFlow[] = [];
  for (const transfer of repository.transfers) {
    const legs = scopedTransferLegs(transfer, ids);
    transfers.push(...legs);
    if (legs.length === 1) boundary.push(...legs);
  }
  // Keep both legs for account balances, but only external legs for returns.
  const remaining = accounts.flatMap(({ account }) =>
    remainingContributions(repository, account.id, transfers),
  );
  return {
    boundary: [...boundary, ...remaining],
    movements: [...transfers, ...remaining],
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
