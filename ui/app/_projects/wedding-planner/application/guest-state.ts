import {
  type CustomFieldValue,
  setWeddingRoles as roles,
  updateGuest,
  updateGuestCustomField,
  type WeddingGuest,
  type WeddingRole,
  weddingGuestSchema,
} from "wedding-planner-domain";
import { editDomain } from "./editor-projection";
import type { WeddingPlanDraft } from "./types";

export function setWeddingRoles(
  plan: WeddingPlanDraft,
  id: string,
  value: WeddingRole[],
): void {
  editDomain(plan, (wedding) => roles(wedding, id, value));
}

export function addGuest(plan: WeddingPlanDraft, id: string, name: string) {
  editDomain(plan, (wedding) => {
    wedding.guests.push(weddingGuestSchema.parse({ id, name: name.trim() }));
  });
}

export type GuestDetailsPatch = Partial<
  Pick<
    WeddingGuest,
    | "email"
    | "phone"
    | "transport"
    | "dietary_needs"
    | "allergies"
    | "accessibility_needs"
    | "accommodation_details"
    | "event_responses"
    | "name"
  >
>;

export function changeGuestDetails(
  plan: WeddingPlanDraft,
  id: string,
  patch: GuestDetailsPatch,
) {
  editDomain(plan, (wedding) => {
    updateGuest(
      wedding,
      id,
      patch,
      { role: "couple" },
      new Date().toISOString(),
    );
  });
}

export function changeCustomField(
  plan: WeddingPlanDraft,
  guestId: string,
  fieldId: string,
  value: CustomFieldValue,
) {
  editDomain(plan, (wedding) => {
    updateGuestCustomField(wedding, {
      guestId,
      fieldId,
      value,
      actor: { role: "couple" },
      changedAt: new Date().toISOString(),
    });
  });
}
