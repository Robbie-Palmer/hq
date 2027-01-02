import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  BUILT_IN_GUEST_FIELDS,
  guestFieldAuthorizer,
  type GuestFieldAction,
  type GuestFieldAuthorizer,
} from "../src/guest-authorization";
import { createCedarGuestFieldAuthorizer } from "../src/guest-authorization-cedar";
import type { GuestAccessRole } from "../src/core/guest-profile";

const checkedInPolicy = readFileSync(
  new URL("../src/guest-authorization.cedar", import.meta.url),
  "utf8",
);
const embeddedPolicyAuthorizer = createCedarGuestFieldAuthorizer();
const checkedInPolicyAuthorizer = createCedarGuestFieldAuthorizer({
  policyText: checkedInPolicy,
});

const authorizers: Array<[string, GuestFieldAuthorizer]> = [
  ["runtime decision table", guestFieldAuthorizer],
  ["embedded policy", embeddedPolicyAuthorizer],
  ["checked-in policy", checkedInPolicyAuthorizer],
];

const roles: GuestAccessRole[] = ["couple", "guest", "export_recipient"];
const actions: GuestFieldAction[] = ["view", "edit"];
const ownershipStates = [true, false] as const;
const ownerOnlyView = new Set([
  "relationship_groups",
  "custom_fields",
  "private_notes",
  "seating_constraints",
  "source_records",
  "field_provenance",
]);
const immutable = new Set(["id", "source_records", "field_provenance"]);
const guestEditable = new Set([
  "name",
  "title",
  "first_name",
  "last_name",
  "suffix",
  "email",
  "phone",
  "attendance",
  "requires_high_chair",
  "dietary_needs",
  "allergies",
  "accessibility_needs",
  "transport",
  "accommodation_details",
  "seating_constraints",
  "event_responses",
]);

function expectedBuiltInDecision(
  role: GuestAccessRole,
  action: GuestFieldAction,
  field: string,
  ownsGuest: boolean,
): boolean {
  if (role === "guest" && !ownsGuest) return false;
  if (action === "view") {
    return role === "couple" || !ownerOnlyView.has(field);
  }
  if (role === "couple") return !immutable.has(field);
  if (role === "guest") return guestEditable.has(field);
  return false;
}

const decisionCases = roles.flatMap((role) =>
  actions.flatMap((action) =>
    ownershipStates.map((ownsGuest) => ({ role, action, ownsGuest })),
  ),
);

const roleSets = Array.from({ length: 8 }, (_unused, mask) =>
  roles.filter((_role, index) => (mask & (1 << index)) > 0),
);
const customAccessCases = roleSets.flatMap((view) =>
  roleSets.map((edit) => ({ view, edit })),
);

describe.each(authorizers)("%s", (_name, authorizer) => {
  describe.each(decisionCases)(
    "$role $action ownsGuest=$ownsGuest",
    ({ role, action, ownsGuest }) => {
      const actorGuestId = ownsGuest ? "target" : "another-guest";
      const actor = {
        role,
        guest_id: role === "guest" ? actorGuestId : undefined,
      };

      it("preserves every built-in field decision", () => {
        for (const field of BUILT_IN_GUEST_FIELDS) {
          expect(
            authorizer.authorize({ action, actor, field, guestId: "target" }),
            field,
          ).toBe(expectedBuiltInDecision(role, action, field, ownsGuest));
        }
      });

      it("uses custom field access without weakening guest ownership", () => {
        for (const customAccess of customAccessCases) {
          const expected =
            customAccess[action].includes(role) &&
            (role !== "guest" || ownsGuest);
          expect(
            authorizer.authorize({
              action,
              actor,
              customAccess,
              field: "custom_fields.meal",
              guestId: "target",
            }),
            `view=[${customAccess.view}] edit=[${customAccess.edit}]`,
          ).toBe(expected);
        }
      });
    },
  );

  it("denies unknown fields, missing custom policy, and unknown actions", () => {
    expect(
      authorizer.authorize({
        action: "view",
        actor: { role: "couple" },
        field: "unknown",
        guestId: "target",
      }),
    ).toBe(false);
    expect(
      authorizer.authorize({
        action: "view",
        actor: { role: "couple" },
        field: "custom_fields.missing",
        guestId: "target",
      }),
    ).toBe(false);
    expect(
      authorizer.authorize({
        action: "delete" as GuestFieldAction,
        actor: { role: "couple" },
        field: "name",
        guestId: "target",
      }),
    ).toBe(false);
  });
});

describe("Cedar policy loading", () => {
  it("fails closed on malformed or invalid policy bundles", () => {
    expect(() =>
      createCedarGuestFieldAuthorizer({ policyText: "this is not Cedar" }),
    ).toThrow("policy parse failure");
    expect(() =>
      createCedarGuestFieldAuthorizer({
        policyText: `@id("wrong-resource")
permit (
  principal is WeddingPlanner::Actor,
  action == WeddingPlanner::Action::"field.view",
  resource is WeddingPlanner::Actor
);`,
      }),
    ).toThrow("validation diagnostics");
  });
});
