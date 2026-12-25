import { minorUnits } from "finance-money";
import {
  type Position,
  type PositionChange,
  PositionChangeSchema,
} from "personal-finance-contracts/positions";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";
import { transferAmountFrom } from "./transfer";

export interface PositionEdit {
  change: PositionChange;
  previous?: Position;
  localDatasetId: string | undefined;
}

function paymentValidator(data: AssetTrackerData) {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const transfers = new Map(data.transfers.map((t) => [t.id, t]));
  return (entry: Position["entries"][number]) => {
    if (entry.accountKey) {
      const a = accounts.get(entry.accountKey);
      if (
        a?.currency !== "GBP" ||
        a.createdAt > entry.date ||
        (a.closedAt && a.closedAt < entry.date)
      )
        return "Choose a GBP account open on the payment date.";
    }
    if (!entry.transferKey) return;
    const t = transfers.get(entry.transferKey);
    // Consume the reference once across all loans.
    transfers.delete(entry.transferKey);
    if (
      !t ||
      accounts.get(t.fromAccountId ?? t.toAccountId ?? "")?.currency !==
        "GBP" ||
      t.date !== entry.date ||
      transferAmountFrom(t) > 10_000_000_000 ||
      minorUnits(transferAmountFrom(t)) !== entry.amountPence
    )
      return "Choose an unused GBP transfer with the same date and amount.";
  };
}

// Validate on the whole workspace. A member view can omit the other party's accounts.
export function positionLinkError(data: AssetTrackerData) {
  if (!data.positions?.length) return;
  const members = new Set(data.household.members.map((m) => m.id));
  const ids = new Set(data.accounts.map((a) => a.id));
  const properties = new Set(
    data.accounts
      .filter((a) => a.currency === "GBP" && a.assetType === "property")
      .map((a) => a.id),
  );
  const paymentError = paymentValidator(data);
  for (const p of data.positions) {
    const id = `position:${p.positionId.toLowerCase()}`;
    if (ids.has(id)) return "Duplicate loan or equity identifier.";
    ids.add(id);
    if ([p.creditor, p.debtor].some((id) => id && !members.has(id)))
      return "Choose an existing household member.";
    if (p.propertyKey && !properties.has(p.propertyKey))
      return "Choose a GBP property.";
    for (const entry of p.entries) {
      const problem = paymentError(entry);
      if (problem) return problem;
    }
  }
}

function checkAllocatingOwner(data: AssetTrackerData, p: Position) {
  // A restored allocation can predate a change in title. Check ownership on edit.
  if (p.propertyKey) {
    const owner = data.ownership.accounts[p.propertyKey];
    if (owner?.kind !== "personal" || owner.memberId !== p.debtor)
      throw new AssetTrackerDataError(
        "Choose a property held solely by the recorded owner.",
      );
  }
}

export function applyPositionEdit(
  data: AssetTrackerData,
  input: PositionEdit,
): AssetTrackerData {
  if (data.household.activeScope.kind !== "household")
    throw new AssetTrackerDataError(
      "Switch to the household to edit loans and equity.",
    );
  const change = PositionChangeSchema.parse(input.change);
  const positions = data.positions ?? [];
  const id =
    change.action === "save" ? change.position.positionId : change.positionId;
  const index = positions.findIndex((p) => p.positionId === id);
  const previous = positions[index];
  if (
    input.localDatasetId !== data.localDatasetId ||
    (change.action === "remove" && !previous) ||
    JSON.stringify(previous) !== JSON.stringify(input.previous)
  )
    throw new AssetTrackerDataError(
      "The workspace or entry has changed. Reload before editing.",
    );
  const next = [...positions];
  if (change.action === "save") {
    const p = change.position;
    checkAllocatingOwner(data, p);
    if (index < 0) next.push(p);
    else next[index] = p;
  } else next.splice(index, 1);
  const updated = { ...data, positions: next };
  const error = positionLinkError(updated);
  if (error) throw new AssetTrackerDataError(error);
  return updated;
}
