"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { useId, useState } from "react";
import {
  AttendanceSchema,
  type CustomFieldDefinition,
  type CustomFieldValue,
  EventResponseStatusSchema,
  guestAccommodationSchema,
  guestTransportSchema,
} from "wedding-planner-domain";
import {
  addGuest,
  changeCustomField,
  changeGuestDetails,
  type GuestDetailsPatch,
} from "../application/guest-state";
import { setAttendance } from "../application/table-state";
import type { Guest, WeddingPlanDraft } from "../application/types";
import { EditorField, EditorSelect } from "./editor-controls";
import { useUnsavedChangesWarning } from "./use-unsaved-changes-warning";

type Update = (change: (draft: WeddingPlanDraft) => void) => void;

export function AddGuest({
  update,
  select,
}: Readonly<{ update: Update; select(id: string): void }>) {
  const [name, setName] = useState("");
  useUnsavedChangesWarning(Boolean(name));
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        const id = crypto.randomUUID();
        update((draft) => addGuest(draft, id, name));
        select(id);
        setName("");
      }}
    >
      <Input
        aria-label="New guest name"
        placeholder="Guest name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" disabled={!name.trim()}>
        Add guest
      </Button>
    </form>
  );
}

type GuestProps = Readonly<{
  guest: Guest;
  change: (patch: GuestDetailsPatch) => void;
}>;

function ContactFields({ guest, change }: GuestProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {(["name", "email", "phone"] as const).map((field) => (
        <label htmlFor={`guest-${field}`} className="editor-label" key={field}>
          {{ name: "Name", email: "Email", phone: "Phone" }[field]}
          <Input
            id={`guest-${field}`}
            defaultValue={guest[field] ?? ""}
            type={
              field === "phone" ? "tel" : field === "email" ? "email" : "text"
            }
            onBlur={(event) => {
              const value = event.currentTarget.value.trim();
              if (field === "name" && !value) {
                event.currentTarget.value = guest.name;
                return;
              }
              if (value !== guest[field]) change({ [field]: value });
            }}
          />
        </label>
      ))}
    </div>
  );
}

function TravelFields({ guest, change }: GuestProps) {
  return (
    <>
      <EditorField label="Transport">
        <EditorSelect
          label="Transport"
          value={guest.transport?.status ?? "unknown"}
          onChange={(status) =>
            change({
              transport: guestTransportSchema.parse({
                ...guest.transport,
                status,
              }),
            })
          }
        >
          <option value="unknown">Undecided</option>
          <option value="needed">Needs transport</option>
          <option value="arranged">Arranged</option>
          <option value="not_needed">Not needed</option>
        </EditorSelect>
      </EditorField>
      {!!guest.accessibility_needs?.length && (
        <EditorField label="Accessible accommodation">
          <EditorSelect
            label="Accessible accommodation"
            value={guest.accommodation_details?.status ?? "unknown"}
            onChange={(status) =>
              change({
                accommodation_details: guestAccommodationSchema.parse({
                  ...guest.accommodation_details,
                  status,
                }),
              })
            }
          >
            <option value="unknown">Undecided</option>
            <option value="needed">Needed</option>
            <option value="requested">Requested</option>
            <option value="arranged">Arranged</option>
            <option value="not_needed">Not needed</option>
          </EditorSelect>
        </EditorField>
      )}
    </>
  );
}

export function GuestDetails({
  guest,
  events,
  customFields,
  update,
}: Readonly<{
  guest: Guest;
  events: { id: string; name: string }[];
  update: Update;
  customFields: CustomFieldDefinition[];
}>) {
  const change = (patch: GuestDetailsPatch) =>
    update((draft) => changeGuestDetails(draft, guest.id, patch));
  return (
    <fieldset className="grid gap-3 mb-6">
      <legend className="editor-label">Guest details</legend>
      <ContactFields guest={guest} change={change} />
      <EditorField label="Wedding RSVP">
        <EditorSelect
          label="Wedding RSVP"
          value={guest.attendance ?? "unknown"}
          onChange={(value) =>
            update((draft) =>
              setAttendance(draft, guest.id, AttendanceSchema.parse(value)),
            )
          }
        >
          <option value="unknown">Awaiting reply</option>
          <option value="yes">Attending</option>
          <option value="no">Declined</option>
        </EditorSelect>
      </EditorField>
      <EventResponses guest={guest} events={events} change={change} />
      {customFields
        .filter((field) => field.access.view.includes("couple"))
        .map((field) => (
          <CustomField
            key={field.id}
            field={field}
            value={guest.custom_fields?.[field.id] ?? null}
            change={(value) =>
              update((draft) =>
                changeCustomField(draft, guest.id, field.id, value),
              )
            }
          />
        ))}
      <GuestNeeds guest={guest} change={change} />
      <TravelFields guest={guest} change={change} />
    </fieldset>
  );
}

function EventResponses({
  events,
  guest,
  change,
}: GuestProps & Readonly<{ events: { id: string; name: string }[] }>) {
  return events.map((event) => {
    const current = guest.event_responses?.[event.id];
    if (current?.invitation !== "invited") return null;
    const label = `${event.name} RSVP`;
    return (
      <EditorField key={event.id} label={label}>
        <EditorSelect
          label={label}
          value={current.response}
          onChange={(value) =>
            change({
              event_responses: {
                ...guest.event_responses,
                [event.id]: {
                  ...current,
                  response: EventResponseStatusSchema.parse(value),
                  responded_at:
                    value === "unknown" ? null : new Date().toISOString(),
                },
              },
            })
          }
        >
          <option value="unknown">Awaiting reply</option>
          <option value="attending">Attending</option>
          <option value="declined">Declined</option>
        </EditorSelect>
      </EditorField>
    );
  });
}

function GuestNeeds({ guest, change }: GuestProps) {
  const labels = {
    dietary_needs: "Dietary needs",
    allergies: "Allergies",
    accessibility_needs: "Accessibility needs",
  };
  return (
    <details>
      <summary className="cursor-pointer">Food and accessibility</summary>
      <p className="editor-hint">Enter one item per line.</p>
      {(Object.keys(labels) as (keyof typeof labels)[]).map((field) => (
        <label className="editor-label block my-2" key={field}>
          {labels[field]}
          <textarea
            className="editor-select"
            rows={2}
            defaultValue={guest[field]?.join("\n") ?? ""}
            onBlur={(event) => {
              const values = event.target.value
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean);
              if (event.target.value !== (guest[field] ?? []).join("\n"))
                change({ [field]: [...new Set(values)] });
            }}
          />
        </label>
      ))}
    </details>
  );
}

function customFieldValue(type: CustomFieldDefinition["type"], input: string) {
  const value = input.trim();
  if (!value) return null;
  if (type === "boolean") return value === "true";
  if (type === "number") return Number(value);
  return value;
}

function CustomField({
  field,
  value,
  change,
}: Readonly<{
  field: CustomFieldDefinition;
  value: CustomFieldValue;
  change(value: CustomFieldValue): void;
}>) {
  const inputId = useId();
  const disabled = !field.access.edit.includes("couple");
  const current = String(value ?? "");
  if (field.type === "choice" || field.type === "boolean") {
    return (
      <EditorField label={field.label}>
        <EditorSelect
          label={field.label}
          value={current}
          disabled={disabled}
          onChange={(raw) => change(customFieldValue(field.type, raw))}
        >
          <option value="">No answer</option>
          {field.type === "choice" ? (
            field.choices.map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))
          ) : (
            <>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </>
          )}
        </EditorSelect>
      </EditorField>
    );
  }
  return (
    <label className="editor-label" htmlFor={inputId}>
      {field.label}
      <Input
        id={inputId}
        type={field.type}
        step={field.type === "number" ? "any" : undefined}
        disabled={disabled}
        defaultValue={current}
        onBlur={(event) => {
          const raw = event.target.value.trim();
          if (raw !== current) change(customFieldValue(field.type, raw));
        }}
      />
    </label>
  );
}
