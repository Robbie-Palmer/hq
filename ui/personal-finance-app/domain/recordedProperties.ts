import {
  type PropertyProfile,
  PropertyProfileSchema,
} from "personal-finance-contracts/property";
import { balanceReviewKey } from "./assetTrackerCommands";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";

export function ukProperty(country: string) {
  return /^(united kingdom|uk|gb|northern ireland|england|scotland|wales)$/i.test(
    country.trim(),
  );
}

export type PropertyEdit = {
  accountId: string;
  reviewedAccountKey: string;
  previous?: PropertyProfile;
  profile: PropertyProfile | null;
};

// Compare schema-normalised values so a different key order after a reload
// cannot make an unchanged profile look like a concurrent edit.
function profileKey(profile?: PropertyProfile) {
  return profile && JSON.stringify(PropertyProfileSchema.parse(profile));
}

export function savePropertyProfile(
  data: AssetTrackerData,
  edit: PropertyEdit,
  today: string,
): AssetTrackerData {
  const id = edit.accountId;
  const account = data.accounts.find((a) => a.id === id);
  const scope = data.household.activeScope;
  const owner = data.ownership.accounts[id];
  if (
    account?.assetType !== "property" ||
    account.closedAt ||
    (scope.kind === "member" &&
      (owner?.kind !== "personal" || owner.memberId !== scope.memberId)) ||
    balanceReviewKey(data, id) !== edit.reviewedAccountKey ||
    profileKey(account.propertyProfile) !== profileKey(edit.previous)
  ) {
    throw new AssetTrackerDataError(
      "This property or household changed. Reload before editing its details.",
    );
  }
  const propertyProfile =
    edit.profile === null
      ? undefined
      : PropertyProfileSchema.parse(edit.profile);
  if (propertyProfile) {
    if (propertyProfile.history.some((period) => period.date > today))
      throw new AssetTrackerDataError(
        "Use today or an earlier date for recorded changes.",
      );
    for (const key of [propertyProfile.receiptId, propertyProfile.expenseId]) {
      if (
        key &&
        !data.accounts.some(
          (a) =>
            a.id === key &&
            !a.closedAt &&
            a.assetType === "cash" &&
            a.currency === account.currency,
        )
      ) {
        throw new AssetTrackerDataError(
          "Choose an open cash account in the property currency.",
        );
      }
    }
  }
  return {
    ...data,
    accounts: data.accounts.map((a) =>
      a.id === id ? { ...a, propertyProfile } : a,
    ),
  };
}
