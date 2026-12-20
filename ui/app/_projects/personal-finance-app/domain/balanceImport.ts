import type { BalanceImport } from "finance-imports";
import { AssetTrackerCommandError } from "./assetTrackerCommands";
import type { AssetTrackerData } from "./assetTrackerData";
import { type BalanceSnapshot, BalanceSnapshotSchema } from "./balanceSnapshot";
import { ownershipShare, snapshotOwnershipKey } from "./household";

export interface ReviewedBalances {
  balances: BalanceImport;
  reviewKey: string;
}

function reviewKey(data: AssetTrackerData) {
  return JSON.stringify([
    data.localDatasetId,
    data.household,
    data.accounts,
    data.ownership.accounts,
    data.snapshots,
    data.ownership.snapshots,
  ]);
}

// Compare against recorded amounts in the original currency, before any
// member allocation or property valuation overlays in the dashboard.
export function balanceImportSource(data: AssetTrackerData) {
  const byAccount = Map.groupBy(data.snapshots, (row) => row.accountId);
  return {
    reviewKey: reviewKey(data),
    memberShare(accountId: string, date: string, memberId: string) {
      const owner =
        data.ownership.snapshots[snapshotOwnershipKey(accountId, date)] ??
        data.ownership.accounts[accountId];
      return owner ? ownershipShare(owner, memberId) : 0;
    },
    accounts: data.accounts.map((account) => ({
      ...account,
      snapshots: byAccount.get(account.id) ?? [],
    })),
  };
}

export function applyBalanceImport(
  data: AssetTrackerData,
  input: ReviewedBalances,
) {
  if (input.reviewKey !== reviewKey(data)) {
    throw new AssetTrackerCommandError(
      "SNAPSHOT_TARGET_CHANGED",
      "Balances, accounts or ownership changed. Reload and review the spreadsheet again.",
    );
  }
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const updates = new Map<string, BalanceSnapshot>();
  for (const row of input.balances) {
    const snapshot = BalanceSnapshotSchema.parse(row);
    const { accountId, date } = snapshot;
    const account = accounts.get(accountId);
    const key = snapshotOwnershipKey(accountId, date);
    if (
      !account ||
      date < account.createdAt ||
      (account.closedAt && date > account.closedAt) ||
      updates.has(key)
    ) {
      throw new AssetTrackerCommandError(
        "SNAPSHOT_TARGET_CHANGED",
        "Check the account dates and map each balance only once.",
      );
    }
    updates.set(key, snapshot);
  }
  const retained = data.snapshots.filter(
    (s) => !updates.has(snapshotOwnershipKey(s.accountId, s.date)),
  );
  return { ...data, snapshots: [...retained, ...updates.values()] };
}
