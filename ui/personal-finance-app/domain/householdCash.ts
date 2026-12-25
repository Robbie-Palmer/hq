import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";
import { memberCashAccounts } from "./household";

export type CashAccountEdit = {
  memberId: string;
  accountId: string | null;
  previous: string | null;
  localDatasetId?: string;
};

export function applyCashAccount(
  data: AssetTrackerData,
  edit: CashAccountEdit,
) {
  const { household } = data;
  const member = household.members.find((m) => m.id === edit.memberId);
  if (
    !member ||
    data.localDatasetId !== edit.localDatasetId ||
    (member.defaultCashAccountId ?? null) !== edit.previous
  )
    throw new AssetTrackerDataError(
      "The household or account choice changed. Reload before saving.",
    );
  if (
    edit.accountId !== null &&
    !memberCashAccounts(data, member.id).some((a) => a.id === edit.accountId)
  )
    throw new AssetTrackerDataError(
      "Choose an open GBP cash account belonging to this person.",
    );
  const members = household.members.map((m) =>
    m === member
      ? { ...m, defaultCashAccountId: edit.accountId ?? undefined }
      : m,
  );
  return { ...data, household: { ...household, members } };
}
