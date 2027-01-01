import { parseWeddingPlan, weddingPlanSchema } from "wedding-planner-domain";
import { z } from "zod";

export const authPath = "/api/wedding-plans/auth";
export const planPath = "/api/wedding-plans/v1/plan";
export const maxPlanBytes = 4 * 1024 * 1024;

// The backup schema normalizes defaults. Also check references between records
// before a write or before a browser accepts a response.
export const planSchema = weddingPlanSchema.strict().transform((plan, ctx) => {
  try {
    return parseWeddingPlan(plan);
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid wedding plan" });
    return z.NEVER;
  }
});

const revision = z.int().positive().max(2147483647);
const planBody = z.strictObject({ plan: planSchema });
export const missingPlanSchema = z.strictObject({
  error: z.strictObject({ code: z.literal("plan_missing") }),
  ownerEmail: z.email(),
});
// The owner always comes from the session. Bind initial copy consent to the
// address shown to the user, even if a different tab changes the session.
export const createPlanSchema = planBody.extend({ expectedEmail: z.email() });
export const replacePlanSchema = planBody.extend({
  id: z.uuid(),
  expectedRevision: revision,
});
export const snapshotSchema = planBody.extend({
  id: z.uuid(),
  revision,
  updatedAt: z.iso.datetime(),
});
export type PlanSnapshot = z.infer<typeof snapshotSchema>;

export * from "./playlists";
