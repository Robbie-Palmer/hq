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

// Deleted balances can leave an ownership entry behind. Only a date with a
// live balance can carry a historical split into the review or the write.
function balanceOwnership(data: AssetTrackerData) {
  const recorded = new Map(
    data.snapshots.map(({ accountId, date }) => {
      const key = snapshotOwnershipKey(accountId, date);
      return [key, data.ownership.snapshots[key]];
    }),
  );
  return (accountId: string, date: string) => {
    const current = data.ownership.accounts[accountId];
    const owner =
      recorded.get(snapshotOwnershipKey(accountId, date)) ?? current;
    const canReplace =
      current?.kind !== "personal" ||
      (owner?.kind === "personal" && owner.memberId === current.memberId);
    return { owner, canReplace };
  };
}

// Compare against recorded amounts in the original currency, before any
// member allocation or property valuation overlays in the dashboard.
export function balanceImportSource(data: AssetTrackerData) {
  const ownershipFor = balanceOwnership(data);
  const byAccount = Map.groupBy(data.snapshots, (row) => row.accountId);
  return {
    reviewKey: reviewKey(data),
    memberShare(accountId: string, date: string, memberId: string) {
      const { owner } = ownershipFor(accountId, date);
      return owner ? ownershipShare(owner, memberId) : 0;
    },
    accounts: data.accounts.map((account) => ({
      ...account,
      snapshots: byAccount.get(account.id) ?? [],
      canReplace: (date: string) => ownershipFor(account.id, date).canReplace,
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
  const ownershipFor = balanceOwnership(data);
  const owners = { ...data.ownership.snapshots };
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
    const { owner, canReplace } = ownershipFor(accountId, date);
    if (!owner || !canReplace) {
      throw new AssetTrackerCommandError(
        "SNAPSHOT_TARGET_CHANGED",
        `Check ownership of ${account.name} on ${date} before importing.`,
      );
    }
    owners[key] = owner;
    updates.set(key, snapshot);
  }
  const retained = data.snapshots.filter(
    (s) => !updates.has(snapshotOwnershipKey(s.accountId, s.date)),
  );
  return {
    ...data,
    snapshots: [...retained, ...updates.values()],
    ownership: { ...data.ownership, snapshots: owners },
  };
}
