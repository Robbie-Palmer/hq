import { parseWeddingPlan } from "wedding-planner-domain";
import { toEditorState } from "./editor-projection";
import { createSampleWeddingPlan } from "./sample-plan";

export function createSampleEditorPlan() {
  return toEditorState(createSampleWeddingPlan());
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
