import { describe, expect, it } from "vitest";
import { createPlannerApplication } from "@/app/_projects/wedding-planner/application/application";
import {
  editorStateToPlan,
  toEditorState,
} from "@/app/_projects/wedding-planner/application/editor-projection";
import { createSampleWeddingPlan } from "@/app/_projects/wedding-planner/application/sample-plan";
import { testPlanRepository } from "./test-plan-repository";

describe("sample wedding plan", () => {
  it("calculates both plans with roles, separate-bed couples, day guests and seating preferences", async () => {
    const wedding = createSampleWeddingPlan();
    const repository = testPlanRepository();
    const planner = createPlannerApplication(repository);
    const state = toEditorState(wedding);
    await planner.save(state);
    expect(editorStateToPlan((await planner.load())!)).toEqual(
      editorStateToPlan(state),
    );
    const tables = await planner.calculateTables(state);
    expect(tables.status).toBe("provisional");
    expect(tables.tables.flatMap((table) => table.guest_ids)).toHaveLength(23);
    expect(
      tables.tables.find((table) => table.id === "top")?.guest_ids,
    ).toHaveLength(8);
    const quinn = tables.tables.find((table) =>
      table.guest_ids.includes("quinn"),
    );
    expect(quinn?.guest_ids).toContain("riley");
    for (const table of tables.tables)
      expect(
        table.guest_ids.length + table.fixed_guests.length,
      ).toBeLessThanOrEqual(table.capacity);
    const rooms = await planner.calculateRooms(state);
    expect(rooms.result.rooms.linen_1).toEqual(["alex"]);
    expect(rooms.parties.flatMap((party) => party.guests)).not.toContain(
      "Milo King",
    );
    expect(rooms.result.cash_flow.already_paid_pence).toBe(15000);
  }, 40000);
});
