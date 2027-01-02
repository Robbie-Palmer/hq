import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WeddingReadinessPreferences } from "wedding-planner-domain";
import { toEditorState } from "@/app/_projects/wedding-planner/application/editor-projection";
import { createSampleWeddingPlan } from "@/app/_projects/wedding-planner/application/sample-plan";
import { ReadinessDashboard } from "@/app/_projects/wedding-planner/components/readiness-dashboard";
import { MilestoneSettings } from "../components/milestone-settings";

describe("readiness dashboard", () => {
  it("shows wedding readiness with resolvable links", () => {
    const state = toEditorState(createSampleWeddingPlan());
    state.guests[0]!.private_notes = ["Secret speech"];
    const { container } = render(<ReadinessDashboard state={state} />);
    expect(container).not.toHaveTextContent("Secret speech");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map((node) => node.textContent),
    ).toEqual(["Resolve first", "Follow up"]);
    expect(container.querySelectorAll("details").length).toBeLessThanOrEqual(9);
    expect(container.querySelector("details[open]")).toBeNull();
    fireEvent.click(screen.getByText("Guest responses"));
    expect(
      screen.getByRole("link", { name: /Uma Hart.*Invitation/ }),
    ).toHaveAttribute("href", "/wedding-planner/guests?guest=uma");
    expect(screen.getByRole("link", { name: /Need a room/ })).toHaveAttribute(
      "href",
      "/wedding-planner/accommodation/inventory",
    );
  });

  it("lets the couple configure the checks used by a milestone", () => {
    const state = toEditorState(createSampleWeddingPlan());
    state.readiness = undefined;
    state.guest_directory?.custom_fields.push({
      id: "meal",
      label: "Meal choice",
      type: "text",
      choices: [],
      access: { view: ["couple"], edit: ["couple"] },
    });
    const onUpdate = vi.fn((change: (draft: typeof state) => void) =>
      change(state),
    );
    render(<MilestoneSettings state={state} onUpdate={onUpdate} />);
    fireEvent.change(screen.getByLabelText("Milestone name"), {
      target: { value: "One month out" },
    });
    fireEvent.change(screen.getByLabelText("Milestone due date"), {
      target: { value: "2027-05-01" },
    });
    fireEvent.click(screen.getByLabelText("Email"));
    fireEvent.click(screen.getByLabelText("Meal choice"));
    fireEvent.click(screen.getByLabelText("Guest responses"));
    fireEvent.click(screen.getByLabelText("Venue CSV"));
    fireEvent.click(screen.getByRole("button", { name: "Add milestone" }));

    expect(onUpdate).toHaveBeenCalledTimes(7);
    const readiness = state.readiness as
      | WeddingReadinessPreferences
      | undefined;
    expect(readiness).toMatchObject({
      active_milestone_id: expect.stringMatching(/^milestone-/),
    });
    expect(readiness?.milestones[0]).toMatchObject({
      name: "One month out",
      due_on: "2027-05-01",
      required_guest_fields: ["email", "custom_fields.meal"],
    });
    expect(readiness?.milestones[0]?.check_ids).not.toContain(
      "guest_responses",
    );
    expect(readiness?.milestones[0]?.required_seating_exports).not.toContain(
      "venue",
    );
    expect(readiness?.milestones).toHaveLength(2);
  });

  it.each([true, false])(
    "distinguishes clear checks from disabled checks (%s)",
    (enabled) => {
      const state = toEditorState(createSampleWeddingPlan());
      const milestone = state.readiness?.milestones[0];
      if (!milestone) throw new Error("Missing milestone");
      milestone.check_ids = enabled ? ["guest_metadata"] : [];
      milestone.required_guest_fields = [];
      render(<ReadinessDashboard state={state} />);
      expect(
        screen.getByText(
          enabled ? /All enabled checks are clear/ : /No checks enabled/,
        ),
      ).toBeVisible();
    },
  );
});
