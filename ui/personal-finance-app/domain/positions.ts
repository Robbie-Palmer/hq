import {
  type Position,
  runningBalances,
} from "personal-finance-contracts/positions";
import type { Account } from "./account";
import type { AssetTrackerData } from "./assetTrackerData";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { type Household, type Ownership, ownershipShare } from "./household";

export function outstandingPence(entries: Position["entries"]) {
  return runningBalances(entries).at(-1)?.outstanding ?? 0;
}

export function positionSign(p: Position, scope: Household["activeScope"]) {
  const included = (id?: string) =>
    Number(
      Boolean(id && (scope.kind === "household" || scope.memberId === id)),
    );
  return included(p.creditor) - included(p.debtor);
}

// Projection only. Never create a second bank transaction or a second property.
function loanType(sign: number) {
  return sign === 1 ? "bonds" : "debt";
}

function positionSeries(
  positions: Position[],
  scope: Household["activeScope"],
) {
  const result: {
    account: Account;
    snapshots: { accountId: string; balance: number; date: string }[];
  }[] = [];
  for (const p of positions) {
    const sign = positionSign(p, scope);
    if (!sign) continue;
    const id = `position:${p.positionId.toLowerCase()}`;
    const equity = p.kind === "equity";
    const byDate = new Map(
      runningBalances(p.entries).map((r) => [r.date, r.outstanding]),
    );
    const first = p.entries[0];
    if (!first) continue;
    result.push({
      account: {
        id,
        name: p.name,
        provider: equity ? "Allocated equity" : "Loans",
        createdAt: first.date,
        currency: "GBP",
        assetType: equity ? "property" : loanType(sign),
        allocatedFromPropertyId: equity && sign < 0 ? p.propertyKey : undefined,
        liquidity: "illiquid",
        expectedAnnualReturn: 0,
      },
      snapshots: Array.from(byDate, ([date, pence]) => ({
        accountId: id,
        date,
        balance: pence ? (sign * pence) / 100 : 0,
      })),
    });
  }
  return result;
}

export function equityAlreadyOwned(p: Position, owner?: Ownership) {
  return Boolean(
    p.kind === "equity" &&
      p.creditor &&
      owner &&
      ownershipShare(owner, p.creditor) > 0,
  );
}

export function visiblePositions(data: AssetTrackerData) {
  const scope = data.household.activeScope;
  const positions = data.positions ?? [];
  if (scope.kind === "household") return positions;
  return positions.filter((p) => positionSign(p, scope) !== 0);
}

// Expand only for net worth and allocation. Keep editable accounts, cash flows
// and investment returns independent of these non-cash adjustments.
export function withPositions(
  repository: AssetTrackerRepository,
  data: AssetTrackerData,
): AssetTrackerRepository {
  const entries = visiblePositions(data).filter(
    (p) => !equityAlreadyOwned(p, data.ownership.accounts[p.propertyKey ?? ""]),
  );
  const series = positionSeries(entries, data.household.activeScope);
  if (!series.length) return repository;
  const accounts = new Map(repository.accounts);
  const names = new Set(Array.from(accounts.values(), (a) => a.name));
  const snapshots = [...repository.snapshots];
  for (const row of series) {
    const label = `${row.account.provider} · ${row.account.name}`;
    let name = label;
    let suffix = 2;
    while (names.has(name)) name = `${label} (${suffix++})`;
    names.add(name);
    accounts.set(row.account.id, { ...row.account, name });
    snapshots.push(...row.snapshots);
  }
  snapshots.sort((a, b) => a.date.localeCompare(b.date));
  return { ...repository, accounts, snapshots };
}
