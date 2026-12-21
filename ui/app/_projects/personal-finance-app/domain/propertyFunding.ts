import { minorUnits, sumAmounts } from "finance-money";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { type CapitalFlow, capitalFlowKind } from "./capitalFlow";
import type { Transfer } from "./transfer";

type Accounts = ReadonlyMap<string, { assetType: string; currency: string }>;

const depositKey = (id: string, date: string) => JSON.stringify([id, date]);

// A recorded contribution takes precedence over transfers on the same day.
// Other dates or principal payments do not account for this deposit.
export function withDepositFlows(
  flows: readonly CapitalFlow[],
  transfers: readonly Transfer[],
  accounts: Accounts,
) {
  const recorded = new Set(
    flows
      .filter((row) => capitalFlowKind(row) === "personalSaving")
      .map((row) => depositKey(row.accountId, row.date)),
  );
  const deposits = new Map<string, CapitalFlow>();
  for (const t of transfers) {
    const home = t.toAccountId;
    if (
      !home ||
      recorded.has(depositKey(home, t.date)) ||
      !t.fromAccountId ||
      t.toAmount != null ||
      t.fromAmount != null
    )
      continue;
    const destination = accounts.get(home);
    if (
      destination?.assetType !== "property" ||
      accounts.get(t.fromAccountId)?.currency !== destination.currency
    )
      continue;
    const key = depositKey(home, t.date);
    const amount = sumAmounts(deposits.get(key)?.amount ?? 0, t.amount);
    deposits.set(key, { accountId: home, date: t.date, amount });
  }
  return [...flows, ...deposits.values()];
}

// Only replace the ownership-based allocation when the entire deposit is
// explained. A partial match could be a separate contribution or a fee.
export function depositTransfers(
  flow: CapitalFlow,
  transfers: readonly Transfer[],
  accounts: Accounts,
) {
  const home = accounts.get(flow.accountId);
  if (
    home?.assetType !== "property" ||
    capitalFlowKind(flow) !== "personalSaving" ||
    flow.amount <= 0
  )
    return [];
  const sources = transfers.filter(
    (t): t is Transfer & { fromAccountId: string } =>
      t.toAccountId === flow.accountId &&
      t.date === flow.date &&
      t.fromAccountId != null &&
      accounts.get(t.fromAccountId)?.currency === home.currency &&
      t.toAmount == null &&
      t.fromAmount == null,
  );
  const total = sources.reduce((sum, t) => sum + minorUnits(t.amount), 0);
  return total === minorUnits(flow.amount) ? sources : [];
}

export type HomeTransfer = {
  id: string;
  date: string;
  from: string;
  to: string;
  amount: number;
};

export function homeFunding(
  repository: AssetTrackerRepository,
  flows: CapitalFlow[],
  converted: readonly CapitalFlow[],
) {
  let unmatched = 0;
  const payments: HomeTransfer[] = [];
  const withdrawals: CapitalFlow[] = [];
  for (const [index, flow] of flows.entries()) {
    const home = repository.accounts.get(flow.accountId);
    if (
      home?.assetType !== "property" ||
      capitalFlowKind(flow) !== "personalSaving"
    )
      continue;
    const sources = depositTransfers(
      flow,
      repository.transfers,
      repository.accounts,
    );
    const value = converted[index]?.amount;
    if (value == null) continue;
    if (!sources.length) {
      unmatched += value;
      continue;
    }
    // Same date and currency, so every leg uses the deposit's FX rate.
    for (const transfer of sources) {
      const accountId = transfer.fromAccountId;
      const amount = value * (transfer.amount / flow.amount);
      withdrawals.push({ accountId, date: transfer.date, amount: -amount });
      payments.push({
        id: transfer.id,
        date: transfer.date,
        from: repository.accounts.get(accountId)?.name ?? accountId,
        to: home.name,
        amount,
      });
    }
  }
  return { unmatched, payments, withdrawals };
}
