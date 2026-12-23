import {
  type HouseholdRelationship,
  HouseholdRelationshipSchema,
  type SetHouseholdRelationship,
  SetHouseholdRelationshipSchema,
} from "personal-finance-contracts/household-relationships";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";

export type RelationshipEdit = {
  relationship: SetHouseholdRelationship;
  previous?: HouseholdRelationship;
  localDatasetId?: string;
};

export function pairKey({
  memberId,
  otherMemberId,
}: Pick<HouseholdRelationship, "memberId" | "otherMemberId">) {
  // IDs need a stable ordering across locales, even for equivalent display text.
  return JSON.stringify(
    memberId < otherMemberId
      ? [memberId, otherMemberId]
      : [otherMemberId, memberId],
  );
}

export function applyRelationship(
  data: AssetTrackerData,
  edit: RelationshipEdit,
) {
  const { household } = data;
  const { memberId, otherMemberId, kind, plannedChange } =
    SetHouseholdRelationshipSchema.parse(edit.relationship);
  const members = new Set(household.members.map((m) => m.id));
  if (
    memberId === otherMemberId ||
    !members.has(memberId) ||
    !members.has(otherMemberId)
  )
    throw new AssetTrackerDataError("Choose two different household members.");
  const key = pairKey({ memberId, otherMemberId });
  const all = household.relationships ?? [];
  const current = all.find((r) => pairKey(r) === key);
  const previous =
    edit.previous && HouseholdRelationshipSchema.parse(edit.previous);
  if (
    edit.localDatasetId !== data.localDatasetId ||
    JSON.stringify(current) !== JSON.stringify(previous)
  )
    throw new AssetTrackerDataError(
      "The household or relationship changed. Reload before saving.",
    );
  const relationships = all.filter((r) => r !== current);
  if (kind) {
    const change =
      plannedChange === undefined ? current?.plannedChange : plannedChange;
    relationships.push(
      HouseholdRelationshipSchema.parse({
        memberId,
        otherMemberId,
        kind,
        ...(change ? { plannedChange: change } : {}),
      }),
    );
  }
  return { ...data, household: { ...household, relationships } };
}
