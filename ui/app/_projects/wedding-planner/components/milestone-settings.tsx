"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { Plus, Settings2 } from "lucide-react";
import {
  defaultWeddingReadinessPreferences,
  readinessCheckIds,
  seatingExportKinds,
} from "wedding-planner-domain";
import { checkLabels } from "../application/readiness";
import type { WeddingPlanDraft } from "../application/types";

const exportLabels = {
  venue: "Venue CSV",
  caterer: "Caterer CSV",
  floor_plan: "Floor plan",
} as const;

type DraftUpdate = (change: (draft: WeddingPlanDraft) => void) => void;
type ReadinessPreferences = NonNullable<WeddingPlanDraft["readiness"]>;
type ReadinessMilestone = ReadinessPreferences["milestones"][number];
type MilestoneUpdate = (
  change: (milestone: ReadinessMilestone) => void,
) => void;
type MilestoneFieldsProps = Readonly<{
  preferences: ReadinessPreferences;
  active: ReadinessMilestone;
  onUpdate: DraftUpdate;
  updateActive: MilestoneUpdate;
}>;

function ensureReadiness(state: WeddingPlanDraft) {
  state.readiness ??= defaultWeddingReadinessPreferences();
  return state.readiness;
}

function MilestoneIdentityFields({
  preferences,
  active,
  onUpdate,
  updateActive,
}: MilestoneFieldsProps) {
  return (
    <>
      <label>
        <span>Milestone</span>
        <select
          value={active.id}
          onChange={(event) =>
            onUpdate((draft) => {
              ensureReadiness(draft).active_milestone_id = event.target.value;
            })
          }
        >
          {preferences.milestones.map((milestone) => (
            <option value={milestone.id} key={milestone.id}>
              {milestone.name}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="readiness-milestone-name">
        <span>Name</span>
        <Input
          id="readiness-milestone-name"
          aria-label="Milestone name"
          value={active.name}
          onChange={(event) =>
            updateActive((milestone) => {
              milestone.name = event.target.value.trim()
                ? event.target.value
                : "Untitled milestone";
            })
          }
        />
      </label>
      <label htmlFor="readiness-milestone-date">
        <span>Due date</span>
        <Input
          id="readiness-milestone-date"
          aria-label="Milestone due date"
          type="date"
          value={active.due_on ?? ""}
          onChange={(event) =>
            updateActive((milestone) => {
              milestone.due_on = event.target.value || null;
            })
          }
        />
      </label>
    </>
  );
}

function MilestoneRequirementFields({
  active,
  updateActive,
  state,
}: Pick<MilestoneFieldsProps, "active" | "updateActive"> & {
  state: WeddingPlanDraft;
}) {
  const fields = new Map([
    ["email", "Email"],
    ["phone", "Phone"],
  ]);
  for (const field of state.guest_directory?.custom_fields ?? []) {
    if (
      field.access.view.includes("couple") &&
      field.access.edit.includes("couple")
    )
      fields.set(`custom_fields.${field.id}`, field.label);
  }
  // Keep requirements from earlier backups visible until explicitly removed.
  for (const field of active.required_guest_fields) {
    if (!fields.has(field)) fields.set(field, field);
  }
  return (
    <fieldset className="readiness-settings-wide">
      <legend>Required guest fields</legend>
      <div className="readiness-check-grid">
        {[...fields].map(([id, label]) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={active.required_guest_fields.includes(id)}
              onChange={(event) =>
                updateActive((milestone) => {
                  milestone.required_guest_fields = event.target.checked
                    ? [...milestone.required_guest_fields, id]
                    : milestone.required_guest_fields.filter(
                        (field) => field !== id,
                      );
                })
              }
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function MilestoneChecks({
  active,
  updateActive,
}: Readonly<{
  active: ReadinessMilestone;
  updateActive: MilestoneUpdate;
}>) {
  return (
    <fieldset className="readiness-settings-wide">
      <legend>Checks used for this milestone</legend>
      <div className="readiness-check-grid">
        {readinessCheckIds.map((checkId) => (
          <label key={checkId}>
            <input
              type="checkbox"
              checked={active.check_ids.includes(checkId)}
              onChange={(event) =>
                updateActive((milestone) => {
                  milestone.check_ids = event.target.checked
                    ? [...milestone.check_ids, checkId]
                    : milestone.check_ids.filter((id) => id !== checkId);
                })
              }
            />
            {checkLabels[checkId]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function MilestoneExports({
  active,
  updateActive,
}: Readonly<{
  active: ReadinessMilestone;
  updateActive: MilestoneUpdate;
}>) {
  return (
    <fieldset className="readiness-settings-wide">
      <legend>Required seating exports</legend>
      <div className="readiness-check-grid">
        {seatingExportKinds.map((kind) => (
          <label key={kind}>
            <input
              type="checkbox"
              checked={active.required_seating_exports.includes(kind)}
              onChange={(event) =>
                updateActive((milestone) => {
                  milestone.required_seating_exports = event.target.checked
                    ? [...milestone.required_seating_exports, kind]
                    : milestone.required_seating_exports.filter(
                        (item) => item !== kind,
                      );
                })
              }
            />
            {exportLabels[kind]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AddMilestoneButton({ onUpdate }: Readonly<{ onUpdate: DraftUpdate }>) {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() =>
        onUpdate((draft) => {
          const readiness = ensureReadiness(draft);
          const id = `milestone-${Date.now().toString(36)}`;
          readiness.milestones.push({
            id,
            name: `Milestone ${readiness.milestones.length + 1}`,
            due_on: null,
            check_ids: [...readinessCheckIds],
            required_guest_fields: [],
            required_seating_exports: [...seatingExportKinds],
          });
          readiness.active_milestone_id = id;
        })
      }
    >
      <Plus size={15} /> Add milestone
    </Button>
  );
}

export function MilestoneSettings({
  state,
  onUpdate,
}: Readonly<{
  state: WeddingPlanDraft;
  onUpdate: DraftUpdate;
}>) {
  const preferences = state.readiness ?? defaultWeddingReadinessPreferences();
  const active =
    preferences.milestones.find(
      (milestone) => milestone.id === preferences.active_milestone_id,
    ) ?? preferences.milestones[0];
  if (!active) throw new Error("Readiness needs at least one milestone");
  const updateActive: MilestoneUpdate = (change) =>
    onUpdate((draft) => {
      const readiness = ensureReadiness(draft);
      const milestone = readiness.milestones.find(
        (candidate) => candidate.id === readiness.active_milestone_id,
      );
      if (milestone) change(milestone);
    });
  return (
    <details open className="readiness-settings">
      <summary>
        <Settings2 size={16} /> Milestone checks
      </summary>
      <div className="readiness-settings-grid">
        <MilestoneIdentityFields
          {...{ preferences, active, onUpdate, updateActive }}
        />
        <MilestoneRequirementFields {...{ state, active, updateActive }} />
        <MilestoneChecks {...{ active, updateActive }} />
        <MilestoneExports {...{ active, updateActive }} />
        <AddMilestoneButton onUpdate={onUpdate} />
      </div>
    </details>
  );
}
