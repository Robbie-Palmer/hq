import { z } from "zod";

export const HOUSEHOLD_RELATIONSHIP_KINDS = [
  "cohabiting",
  "married",
  "civil-partnership",
] as const;
export const HouseholdRelationshipKindSchema = z.enum(HOUSEHOLD_RELATIONSHIP_KINDS);
export type HouseholdRelationshipKind = z.infer<typeof HouseholdRelationshipKindSchema>;

const memberId = z.string().trim().min(1).max(500);
export const RelationshipChangeSchema = z.object({
  kind: HouseholdRelationshipKindSchema,
  when: z.union([z.string().max(7).regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/), z.iso.date().max(10)]),
});
export type RelationshipChange = z.infer<typeof RelationshipChangeSchema>;

const pair = z.object({ memberId, otherMemberId: memberId });
export const HouseholdRelationshipSchema = pair.extend({
  kind: HouseholdRelationshipKindSchema,
  plannedChange: RelationshipChangeSchema.optional(),
}).refine(r => r.kind !== r.plannedChange?.kind, "Choose a different planned relationship.");
export type HouseholdRelationship = z.infer<typeof HouseholdRelationshipSchema>;
export const SetHouseholdRelationshipSchema = pair.extend({
  kind: HouseholdRelationshipKindSchema.nullable(),
  // Explicit null cancels a plan. Old clients omit this property.
  plannedChange: RelationshipChangeSchema.nullish(),
}).refine(r => !r.plannedChange || (r.kind !== null && r.kind !== r.plannedChange.kind),
  "Choose a current relationship and a different planned relationship.");
export type SetHouseholdRelationship = z.infer<typeof SetHouseholdRelationshipSchema>;

/** A trial never changes the confirmed status. Within a month-only plan, both outcomes are possible. */
export function projectedRelationship(relationship: HouseholdRelationship, on: string) {
  const change = relationship.plannedChange;
  if (!change) return relationship.kind;
  if (change.when === on.slice(0, 7)) return undefined;
  return on < change.when ? relationship.kind : change.kind;
}
