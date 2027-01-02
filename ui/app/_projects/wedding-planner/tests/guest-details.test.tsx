import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { parseWeddingPlan } from "wedding-planner-domain";
import { newEditorPlan } from "../application/bootstrap";
import { toEditorState } from "../application/editor-projection";
import { canonicalWeddingPlan } from "../application/queries";
import { AddGuest, GuestDetails } from "../components/guest-details";

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function edit(label: string, value: string) {
  change(label, value);
  fireEvent.blur(screen.getByLabelText(label));
}

it("adds a named guest to an empty plan and selects only the new record", () => {
  const state = newEditorPlan(["A", "B"]);
  const select = vi.fn();
  render(<AddGuest update={(apply) => apply(state)} select={select} />);
  const submit = screen.getByRole("button", { name: "Add guest" });
  change("New guest name", "  ");
  expect(submit).toBeDisabled();
  fireEvent.submit(screen.getByLabelText("New guest name"));
  expect(select).not.toHaveBeenCalled();
  change("New guest name", "  Rowan  ");
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  fireEvent.click(submit);
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
  expect(state.guests).toMatchObject([
    { name: "Rowan", attendance: "unknown" },
  ]);
  expect(select).toHaveBeenCalledWith(state.guests[0]?.id);
  expect(screen.getByLabelText("New guest name")).toHaveValue("");
});

function directory() {
  const access = { view: ["couple"], edit: ["couple"] };
  const state = toEditorState(
    parseWeddingPlan({
      version: 2,
      hosts: ["A", "B"],
      seating: { top_table_capacity: 2, table_capacities: [6] },
      guests: [
        {
          id: "sam",
          name: "Sam",
          private_notes: ["Surprise"],
          event_responses: {
            brunch: { invitation: "invited", response: "unknown" },
          },
        },
      ],
      guest_directory: {
        events: [
          { id: "brunch", name: "Brunch" },
          { id: "dinner", name: "Dinner" },
        ],
        custom_fields: [
          {
            id: "meal",
            type: "choice",
            label: "Meal",
            choices: ["Pasta", "Rice"],
            access,
          },
          { id: "speech", type: "boolean", label: "Speech", access },
          { id: "count", type: "number", label: "Seats", access },
          { id: "request", type: "text", label: "Request", access },
          {
            id: "code",
            type: "text",
            label: "Booking code",
            access: { view: ["couple"], edit: [] },
          },
          {
            id: "hidden",
            type: "text",
            label: "Staff only",
            access: { view: [], edit: [] },
          },
        ],
      },
    }),
  );
  function editor() {
    const guest = state.guests[0];
    const directory = state.guest_directory;
    if (!guest || !directory) throw new Error("Missing test guest");
    return (
      <GuestDetails
        guest={guest}
        events={directory.events}
        customFields={directory.custom_fields}
        update={(apply) => {
          apply(state);
          view.rerender(editor());
        }}
      />
    );
  }
  const view = render(editor());
  return () => canonicalWeddingPlan(state).guests[0];
}

it("saves contact and travel details while preserving notes and invitation scope", () => {
  const read = directory();
  edit("Name", "   ");
  expect(screen.getByLabelText("Name")).toHaveValue("Sam");
  edit("Name", " Sam Gray ");
  edit("Email", "sam@example.test");
  edit("Phone", " 01234 ");
  change("Wedding RSVP", "yes");
  expect(screen.queryByLabelText("Dinner RSVP")).toBeNull();
  change("Brunch RSVP", "attending");
  expect(read()?.event_responses.brunch?.responded_at).toEqual(
    expect.any(String),
  );
  change("Brunch RSVP", "unknown");
  expect(screen.queryByLabelText("Accessible accommodation")).toBeNull();
  edit("Dietary needs", "Vegan\n Vegan \n");
  edit("Allergies", "Nuts\n\nMilk");
  edit("Accessibility needs", "Step-free access");
  change("Accessible accommodation", "requested");
  change("Transport", "arranged");
  expect(read()).toMatchObject({
    name: "Sam Gray",
    email: "sam@example.test",
    phone: "01234",
    attendance: "yes",
    event_responses: { brunch: { response: "unknown", responded_at: null } },
    dietary_needs: ["Vegan"],
    allergies: ["Nuts", "Milk"],
    accessibility_needs: ["Step-free access"],
    accommodation_details: { status: "requested" },
    transport: { status: "arranged" },
    private_notes: ["Surprise"],
  });
});

it("preserves typed custom answers and honors separate view and edit permissions", () => {
  const read = directory();
  expect(screen.queryByLabelText("Staff only")).toBeNull();
  expect(screen.getByLabelText("Booking code")).toBeDisabled();
  change("Meal", "Rice");
  change("Speech", "false");
  edit("Seats", "2");
  edit("Request", "  Near exit ");
  expect(read()?.custom_fields).toEqual({
    meal: "Rice",
    speech: false,
    count: 2,
    request: "Near exit",
  });
  change("Speech", "");
  edit("Seats", "");
  expect(read()?.custom_fields).toMatchObject({ speech: null, count: null });
});
