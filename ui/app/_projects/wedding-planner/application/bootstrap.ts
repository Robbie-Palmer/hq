import { parseWeddingPlan } from "wedding-planner-domain";
import type { PlannerApplication } from "./application";
import { toEditorState } from "./editor-projection";
import { createSampleWeddingPlan } from "./sample-plan";

export function createSampleEditorPlan() {
  return toEditorState(createSampleWeddingPlan());
}

export async function loadEditorPlan(
  application: PlannerApplication,
  seedSample: boolean,
) {
  const existing = await application.load();
  if (existing || !seedSample) return existing;
  const sample = createSampleEditorPlan();
  await application.save(sample);
  return sample;
}

export function newEditorPlan(hosts: string[]) {
  return toEditorState(
    parseWeddingPlan({
      version: 2,
      hosts: hosts.map((name) => name.trim()).filter(Boolean),
      guests: [],
      seating: { top_table_capacity: 10, table_capacities: [8] },
    }),
  );
}
