import {
  type Account,
  type AccountId,
  type AssetType,
  accountLiquidity,
  isLiability,
} from "./account";
import {
  computeMoneyWeightedReturn,
  type ExternalFlow,
} from "./assetTrackerAnalytics";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import {
  type AccountDetailView,
  type AccountSummaryView,
  buildAccountReadModel,
  buildLinkage,
  type NetWorthDataPoint,
  toNetWorthTimeSeries,
} from "./assetTrackerViews";
import type { BalanceSnapshot } from "./balanceSnapshot";
import { DEFAULT_BASE_CURRENCY } from "./currency";
import type { ExposureSource } from "./exposure";
import {
  convertAccountAmountAtDate,
  valuationDates,
  valueAccountAtDate,
  valuePortfolioAtDate,
} from "./portfolioValuation";
import { transferAmountFrom, transferAmountTo } from "./transfer";
import {
  type ExchangeRateObservation,
  effectiveObservations,
} from "./valuation";

function exchangeRateDetail(
  observation: ExchangeRateObservation,
  date: string,
  targetCurrency: string,
) {
  const inverted = observation.fromCurrency === targetCurrency;
  let method: "direct" | "inverse" | "triangulated" = "direct";
  if (observation.derivation?.method === "triangulated") {
    method = "triangulated";
  } else if (inverted || observation.derivation?.method === "inverse") {
    method = "inverse";
  }
  return {
    observationId: observation.id,
    fromCurrency: observation.fromCurrency,
    toCurrency: observation.toCurrency,
    rate: observation.rate,
    source: observation.source.label ?? observation.source.id,
    effectiveDate: observation.validAt,
    carriedForward:
      observation.validAt < date ||
      (observation.providerObservations?.some((provider) => provider.carried) ??
        false),
    method,
  };
}

function needsExplicitValuation(repository: AssetTrackerRepository): boolean {
  const baseCurrency =
    repository.settings.baseCurrency ?? DEFAULT_BASE_CURRENCY;
  return (
    repository.holdingObservations.length > 0 ||
    repository.selectedPropertyValues.size > 0 ||
    Array.from(repository.accounts.values()).some(
      (account) => account.currency !== baseCurrency,
    )
  );
}

function netWorthConversionDetail(
  repository: AssetTrackerRepository,
  valuation: ReturnType<typeof valuePortfolioAtDate>,
  effectiveRates: ReadonlyMap<string, ExchangeRateObservation>,
  date: string,
): NonNullable<NetWorthDataPoint["conversion"]> {
  return {
    targetCurrency: valuation.baseCurrency,
    status: valuation.total == null ? "incomplete" : "complete",
    partialTotal: valuation.partialTotal,
    accounts: [...valuation.byAccount.values()]
      .filter(
        (accountValuation) =>
          accountValuation.nativeValue != null ||
          accountValuation.value != null ||
          accountValuation.issues.length > 0,
      )
      .map((accountValuation) => {
        const account = repository.accounts.get(accountValuation.accountId);
        const rates = accountValuation.inputObservationIds.flatMap((id) => {
          const observation = effectiveRates.get(id);
          return observation == null
            ? []
            : [
                exchangeRateDetail(
                  observation,
                  date,
                  accountValuation.baseCurrency,
                ),
              ];
        });
        return {
          accountId: accountValuation.accountId,
          accountName: account?.name ?? accountValuation.accountId,
          nativeValue: accountValuation.nativeValue,
          nativeCurrency: accountValuation.nativeCurrency,
          convertedValue: accountValuation.value,
          rates,
          issues: accountValuation.issues.map((issue) => ({
            kind: issue.kind,
            currency: issue.currency,
            observedAt: issue.observedAt,
          })),
          housingValue: accountValuation.housingValue,
        };
      }),
  };
}

export function getAllAccountSummaries(
  repository: AssetTrackerRepository,
): AccountSummaryView[] {
  return buildAccountReadModels(repository).summaries;
}

export function getAccountDetail(
  repository: AssetTrackerRepository,
  accountId: AccountId,
): AccountDetailView | null {
  return buildAccountReadModels(repository).detailsById.get(accountId) ?? null;
}

export function getAllAccountDetails(
  repository: AssetTrackerRepository,
): AccountDetailView[] {
  return buildAccountReadModels(repository).details;
}

export type AccountReadModels = {
  summaries: AccountSummaryView[];
  details: AccountDetailView[];
  detailsById: ReadonlyMap<AccountId, AccountDetailView>;
};

/** Builds summary and detail views through one snapshot and valuation pass. */
export function buildAccountReadModels(
  repository: AssetTrackerRepository,
): AccountReadModels {
  const valuationDate = valuationDates(repository).at(-1);
  const accountsWithHoldings = new Set(
    repository.holdingObservations.map((observation) => observation.accountId),
  );
  const summaries: AccountSummaryView[] = [];
  const details: AccountDetailView[] = [];
  const detailsById = new Map<AccountId, AccountDetailView>();

  for (const account of repository.accounts.values()) {
    let { summary, detail } = buildAccountReadModel(
      account,
      repository.snapshots,
      repository.transfers,
      repository.capitalFlows,
    );
    if (
      valuationDate != null &&
      (accountsWithHoldings.has(account.id) ||
        repository.selectedPropertyValues.has(account.id))
    ) {
      const valuation = valueAccountAtDate(repository, account, valuationDate);
      summary = {
        ...summary,
        latestBalance: valuation.nativeValue,
        latestSnapshotDate: valuationDate,
      };
      detail = {
        ...detail,
        latestBalance: valuation.nativeValue,
        latestSnapshotDate: valuationDate,
        gainLoss:
          valuation.nativeValue == null || detail.netContributed == null
            ? null
            : valuation.nativeValue - detail.netContributed,
      };
    }
    summaries.push(summary);
    details.push(detail);
    detailsById.set(account.id, detail);
  }

  return { summaries, details, detailsById };
}

export function getAccountsByAssetType(
  repository: AssetTrackerRepository,
  assetType: AssetType,
): AccountSummaryView[] {
  return getAllAccountSummaries(repository).filter(
    (account) => account.assetType === assetType,
  );
}

export function getNetWorthTimeSeries(
  repository: AssetTrackerRepository,
): NetWorthDataPoint[] {
  if (needsExplicitValuation(repository)) {
    const accounts = Array.from(repository.accounts.values());
    const { absorbedIds, mortgagesByProperty } = buildLinkage(accounts);
    const effectiveRates = new Map(
      effectiveObservations(repository.exchangeRateObservations).map(
        (observation) => [observation.id, observation],
      ),
    );
    return valuationDates(repository).map((date) => {
      const valuation = valuePortfolioAtDate(repository, date);
      const point: NetWorthDataPoint = {
        date,
        total: valuation.total,
        conversion: netWorthConversionDetail(
          repository,
          valuation,
          effectiveRates,
          date,
        ),
      };
      for (const account of accounts) {
        if (
          absorbedIds.has(account.id) ||
          (account.closedAt != null && account.closedAt <= date)
        ) {
          continue;
        }
        const mortgageIds = mortgagesByProperty.get(account.id) ?? [];
        const componentValues = [account.id, ...mortgageIds]
          .filter((id) => {
            const closedAt = repository.accounts.get(id)?.closedAt;
            return closedAt == null || closedAt > date;
          })
          .map((id) => valuation.byAccount.get(id)?.value ?? null);
        if (componentValues.some((value) => value == null)) continue;
        point[account.name] = componentValues.reduce<number>(
          (sum, value) => sum + (value ?? 0),
          0,
        );
      }
      return point;
    });
  }
  return toNetWorthTimeSeries(
    Array.from(repository.accounts.values()),
    repository.snapshots,
    repository.capitalFlows,
  );
}

export function getLatestPortfolioValuation(
  repository: AssetTrackerRepository,
) {
  const date = valuationDates(repository).at(-1);
  return date == null ? null : valuePortfolioAtDate(repository, date);
}

export type PortfolioPositionSummary = {
  date: string;
  grossAssets: number;
  liabilities: number;
  liquidAssets: number;
  netWorth: number;
};

/**
 * Current household position in the reporting currency. Gross assets and
 * liabilities stay separate here, even when a liability is linked to an asset.
 */
export function getPortfolioPositionSummary(
  repository: AssetTrackerRepository,
): PortfolioPositionSummary | null {
  const valuation = getLatestPortfolioValuation(repository);
  if (valuation?.total == null) return null;

  let grossAssets = 0;
  let liabilities = 0;
  let liquidAssets = 0;
  for (const account of repository.accounts.values()) {
    if (account.closedAt != null && account.closedAt <= valuation.date)
      continue;
    const value = valuation.byAccount.get(account.id)?.value;
    if (value == null) return null;
    if (value >= 0) {
      grossAssets += value;
      if (
        !isLiability(account.assetType) &&
        accountLiquidity(account) !== "illiquid"
      ) {
        liquidAssets += value;
      }
    } else {
      liabilities += Math.abs(value);
    }
  }

  return {
    date: valuation.date,
    grossAssets,
    liabilities,
    liquidAssets,
    netWorth: valuation.total,
  };
}

export type PortfolioContributionDataPoint = {
  date: string;
  /** Deposits less withdrawals accumulated across the whole portfolio. */
  contributedCapital: number;
};

type BaseCurrencyFlow = { date: string; amount: number };

function convertCapitalFlows(
  repository: AssetTrackerRepository,
): BaseCurrencyFlow[] | null {
  const converted: BaseCurrencyFlow[] = [];
  for (const flow of repository.capitalFlows) {
    const amount = convertAccountAmountAtDate(
      repository,
      flow.accountId,
      flow.amount,
      flow.date,
    );
    if (amount == null) return null;
    converted.push({ date: flow.date, amount });
  }
  return converted;
}

function convertExternalTransfer(
  repository: AssetTrackerRepository,
  transfer: AssetTrackerRepository["transfers"][number],
): BaseCurrencyFlow | "internal" | null {
  if (transfer.fromAccountId == null && transfer.toAccountId != null) {
    const amount = convertAccountAmountAtDate(
      repository,
      transfer.toAccountId,
      transferAmountTo(transfer),
      transfer.date,
    );
    return amount == null ? null : { date: transfer.date, amount };
  }
  if (transfer.toAccountId == null && transfer.fromAccountId != null) {
    const amount = convertAccountAmountAtDate(
      repository,
      transfer.fromAccountId,
      transferAmountFrom(transfer),
      transfer.date,
    );
    return amount == null ? null : { date: transfer.date, amount: -amount };
  }
  return "internal";
}

function getExternalFlowsInBaseCurrency(
  repository: AssetTrackerRepository,
): BaseCurrencyFlow[] | null {
  const flows: BaseCurrencyFlow[] = [];
  for (const transfer of repository.transfers) {
    const converted = convertExternalTransfer(repository, transfer);
    if (converted == null) return null;
    if (converted !== "internal") flows.push(converted);
  }
  return flows;
}

/**
 * Portfolio-level cumulative contributed capital, kept independent of market
 * value. Equal signed flows for an internal transfer cancel in the total.
 */
export function getPortfolioContributionTimeSeries(
  repository: AssetTrackerRepository,
): PortfolioContributionDataPoint[] {
  const capitalFlows = convertCapitalFlows(repository);
  const externalTransfers = getExternalFlowsInBaseCurrency(repository);
  if (capitalFlows == null || externalTransfers == null) return [];
  const flows = [...capitalFlows, ...externalTransfers];
  flows.sort((a, b) => a.date.localeCompare(b.date));

  const points: PortfolioContributionDataPoint[] = [];
  let contributedCapital = 0;
  for (const flow of flows) {
    contributedCapital =
      Math.round((contributedCapital + flow.amount) * 100) / 100;
    const currentDate = points.at(-1);
    if (currentDate?.date === flow.date) {
      currentDate.contributedCapital = contributedCapital;
    } else {
      points.push({ date: flow.date, contributedCapital });
    }
  }
  return points;
}

export type AssetAllocationDataPoint = {
  date: string;
  /** Positive net asset buckets used as the percentage denominator. */
  totalAssets: number;
} & Partial<Record<AssetType, number>>;

function isExcludedFromAllocation(
  account: Account,
  date: string,
  absorbedIds: ReadonlySet<AccountId>,
): boolean {
  return (
    absorbedIds.has(account.id) ||
    isLiability(account.assetType) ||
    (account.closedAt != null && account.closedAt <= date)
  );
}

function allocationLinkage(accounts: Account[]) {
  const { absorbedIds, mortgagesByProperty: deductionsByProperty } =
    buildLinkage(accounts);
  for (const { id, allocatedFromPropertyId } of accounts) {
    if (!allocatedFromPropertyId) continue;
    const deductions = deductionsByProperty.get(allocatedFromPropertyId) ?? [];
    deductions.push(id);
    deductionsByProperty.set(allocatedFromPropertyId, deductions);
    absorbedIds.add(id);
  }
  return { absorbedIds, deductionsByProperty };
}

function getNetAssetBalance(
  account: Account,
  date: string,
  latestByAccount: ReadonlyMap<AccountId, number>,
  deductionsByProperty: ReadonlyMap<AccountId, readonly AccountId[]>,
  accountsById: ReadonlyMap<AccountId, Account>,
): number | null {
  let balance = latestByAccount.get(account.id);
  if (balance == null) return null;

  for (const deductionId of deductionsByProperty.get(account.id) ?? []) {
    const deduction = accountsById.get(deductionId);
    if (deduction?.closedAt != null && deduction.closedAt <= date) continue;
    balance += latestByAccount.get(deductionId) ?? 0;
  }
  return balance;
}

function buildAllocationPoint(
  date: string,
  accounts: readonly Account[],
  accountsById: ReadonlyMap<AccountId, Account>,
  latestByAccount: ReadonlyMap<AccountId, number>,
  absorbedIds: ReadonlySet<AccountId>,
  deductionsByProperty: ReadonlyMap<AccountId, readonly AccountId[]>,
): AssetAllocationDataPoint | null {
  const totals = new Map<AssetType, number>();
  for (const account of accounts) {
    if (isExcludedFromAllocation(account, date, absorbedIds)) continue;
    const balance = getNetAssetBalance(
      account,
      date,
      latestByAccount,
      deductionsByProperty,
      accountsById,
    );
    if (balance == null || balance <= 0) continue;
    totals.set(
      account.assetType,
      (totals.get(account.assetType) ?? 0) + balance,
    );
  }

  const totalAssets = Array.from(totals.values()).reduce(
    (sum, value) => sum + value,
    0,
  );
  if (totalAssets <= 0) return null;

  const point: AssetAllocationDataPoint = { date, totalAssets };
  for (const [assetType, total] of totals) {
    point[assetType] = total / totalAssets;
  }
  return point;
}

function buildValuedAllocationPoint(
  repository: AssetTrackerRepository,
  accounts: readonly Account[],
  absorbedIds: ReadonlySet<AccountId>,
  deductionsByProperty: ReadonlyMap<AccountId, readonly AccountId[]>,
  date: string,
): AssetAllocationDataPoint | null {
  const valuation = valuePortfolioAtDate(repository, date);
  if (valuation.total == null) return null;
  const totals = new Map<AssetType, number>();
  for (const account of accounts) {
    if (isExcludedFromAllocation(account, date, absorbedIds)) continue;
    const ids = [
      account.id,
      ...(deductionsByProperty.get(account.id) ?? []).filter((id) =>
        valuation.byAccount.has(id),
      ),
    ];
    const values = ids.map((id) => valuation.byAccount.get(id)?.value ?? null);
    if (values.some((value) => value == null)) continue;
    const value = values.reduce<number>(
      (sum, current) => sum + (current ?? 0),
      0,
    );
    if (value <= 0) continue;
    totals.set(account.assetType, (totals.get(account.assetType) ?? 0) + value);
  }
  const totalAssets = [...totals.values()].reduce(
    (sum, value) => sum + value,
    0,
  );
  if (totalAssets <= 0) return null;
  const point: AssetAllocationDataPoint = { date, totalAssets };
  for (const [assetType, value] of totals) {
    point[assetType] = value / totalAssets;
  }
  return point;
}

function exposureSources(
  repository: AssetTrackerRepository,
  account: Account,
  item: ReturnType<typeof valueAccountAtDate>,
  amount: number,
): ExposureSource[] {
  const { assetType } = account;
  if (item.instrumentValues && assetType !== "property") {
    return item.instrumentValues.flatMap(({ instrumentId, value }) => {
      if (value == null || value <= 0) return [];
      const instrument = repository.instruments.get(instrumentId);
      return [
        {
          id: `instrument-${instrumentId}`,
          name: instrument?.name ?? instrumentId,
          accountName: account.name,
          accountKey: `account-${account.id}`,
          assetType,
          amount: value,
          cashCurrency: assetType === "cash" ? account.currency : undefined,
          instrument: true,
          symbol: instrument?.symbol,
        },
      ];
    });
  }
  return [
    {
      id: `account-${account.id}`,
      name: account.name,
      amount,
      assetType,
      cashCurrency: assetType === "cash" ? account.currency : undefined,
      propertyCountry: account.propertyProfile?.country,
      propertyRegion: account.propertyProfile?.region,
      propertyCurrency:
        assetType === "property"
          ? (item.nativeCurrency ?? undefined)
          : undefined,
    },
  ];
}

/** Positive assets grouped for allocation and underlying-exposure analysis. */
export function getDiversification(
  repository: AssetTrackerRepository,
  valuation = getLatestPortfolioValuation(repository),
) {
  if (!valuation) return null;
  const accounts = Array.from(repository.accounts.values());
  const { absorbedIds, deductionsByProperty } = allocationLinkage(accounts);
  const sources: ExposureSource[] = [];
  const missing: string[] = [];
  for (const account of accounts) {
    if (isExcludedFromAllocation(account, valuation.date, absorbedIds))
      continue;
    const item = valuation.byAccount.get(account.id);
    if (!item) continue;
    const ids = [
      account.id,
      ...(deductionsByProperty.get(account.id) ?? []).filter((id) =>
        valuation.byAccount.has(id),
      ),
    ];
    const values = ids.map((id) => valuation.byAccount.get(id)?.value ?? null);
    if (values.some((value) => value == null)) {
      missing.push(account.name);
      continue;
    }
    const amount = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    if (amount <= 0) continue;
    sources.push(...exposureSources(repository, account, item, amount));
  }
  return { date: valuation.date, sources, missing };
}

/**
 * Deduct mortgages and outgoing equity shares from each home before
 * excluding negative balances and standalone liabilities from allocation.
 */
export function getAssetAllocationTimeSeries(
  repository: AssetTrackerRepository,
): AssetAllocationDataPoint[] {
  const accounts = Array.from(repository.accounts.values());
  const { absorbedIds, deductionsByProperty } = allocationLinkage(accounts);
  if (needsExplicitValuation(repository)) {
    return valuationDates(repository).flatMap((date) => {
      const point = buildValuedAllocationPoint(
        repository,
        accounts,
        absorbedIds,
        deductionsByProperty,
        date,
      );
      return point == null ? [] : [point];
    });
  }
  const accountsById = new Map(
    accounts.map((account) => [account.id, account]),
  );
  const dates = Array.from(
    new Set(repository.snapshots.map((snapshot) => snapshot.date)),
  ).sort((a, b) => a.localeCompare(b));
  const snapshots = repository.snapshots.toSorted((a, b) =>
    a.date.localeCompare(b.date),
  );
  const latestByAccount = new Map<AccountId, number>();
  let snapshotIndex = 0;
  const points: AssetAllocationDataPoint[] = [];

  for (const date of dates) {
    let snapshot = snapshots[snapshotIndex];
    while (snapshot && snapshot.date <= date) {
      latestByAccount.set(snapshot.accountId, snapshot.balance);
      snapshotIndex++;
      snapshot = snapshots[snapshotIndex];
    }
    const point = buildAllocationPoint(
      date,
      accounts,
      accountsById,
      latestByAccount,
      absorbedIds,
      deductionsByProperty,
    );
    if (point) points.push(point);
  }
  return points;
}

/**
 * Annualised growth of the whole portfolio, excluding external money in/out
 * (recorded transfers with an external side). Internal transfers between
 * accounts cancel out of the net worth total, so they need no adjustment.
 */
export function getPortfolioAnnualReturn(
  repository: AssetTrackerRepository,
): number | null {
  const netWorth = getNetWorthTimeSeries(repository);
  if (netWorth.some((point) => point.total == null)) return null;
  const balances = netWorth.map((point) => ({
    date: point.date,
    balance: point.total ?? 0,
  }));
  const externalFlows: ExternalFlow[] | null =
    getExternalFlowsInBaseCurrency(repository);
  if (externalFlows == null) return null;
  return computeMoneyWeightedReturn(balances, externalFlows);
}

function getValuedTotalByAssetType(
  repository: AssetTrackerRepository,
): { assetType: AssetType; total: number }[] {
  const date = valuationDates(repository).at(-1);
  if (date == null) return [];
  const valuation = valuePortfolioAtDate(repository, date);
  if (valuation.total == null) return [];
  const accounts = Array.from(repository.accounts.values());
  const { absorbedIds, mortgagesByProperty } = buildLinkage(accounts);
  const totals = new Map<AssetType, number>();
  for (const account of accounts) {
    if (absorbedIds.has(account.id) || account.closedAt != null) continue;
    const ids = [account.id, ...(mortgagesByProperty.get(account.id) ?? [])];
    const value = ids.reduce(
      (sum, id) => sum + (valuation.byAccount.get(id)?.value ?? 0),
      0,
    );
    totals.set(account.assetType, (totals.get(account.assetType) ?? 0) + value);
  }
  return [...totals].map(([assetType, total]) => ({ assetType, total }));
}

function latestSnapshotsByAccount(
  snapshots: readonly BalanceSnapshot[],
): Map<AccountId, BalanceSnapshot> {
  const latestSnapshots = new Map<AccountId, BalanceSnapshot>();
  for (const snapshot of snapshots) {
    const existing = latestSnapshots.get(snapshot.accountId);
    if (existing == null || snapshot.date > existing.date) {
      latestSnapshots.set(snapshot.accountId, snapshot);
    }
  }
  return latestSnapshots;
}

function getLegacyTotalByAssetType(
  repository: AssetTrackerRepository,
): { assetType: AssetType; total: number }[] {
  const totals = new Map<AssetType, number>();
  const latestSnapshots = latestSnapshotsByAccount(repository.snapshots);
  const accounts = Array.from(repository.accounts.values());
  const { absorbedIds, mortgagesByProperty } = buildLinkage(accounts);
  for (const account of accounts) {
    if (absorbedIds.has(account.id) || account.closedAt != null) continue;
    let balance = latestSnapshots.get(account.id)?.balance ?? 0;
    for (const mortgageId of mortgagesByProperty.get(account.id) ?? []) {
      if (repository.accounts.get(mortgageId)?.closedAt != null) continue;
      balance += latestSnapshots.get(mortgageId)?.balance ?? 0;
    }
    totals.set(
      account.assetType,
      (totals.get(account.assetType) ?? 0) + balance,
    );
  }

  return Array.from(totals.entries()).map(([assetType, total]) => ({
    assetType,
    total,
  }));
}

/**
 * Net worth composition by asset type. Mortgages secured on a property are
 * folded into that property (so it contributes equity, not gross value);
 * other liabilities surface as their own negative totals.
 */
export function getTotalByAssetType(
  repository: AssetTrackerRepository,
): { assetType: AssetType; total: number }[] {
  return needsExplicitValuation(repository)
    ? getValuedTotalByAssetType(repository)
    : getLegacyTotalByAssetType(repository);
}
