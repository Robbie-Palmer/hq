import { createRoute, z } from "@hono/zod-openapi";
import {
  createPlanSchema,
  missingPlanSchema,
  planSchema,
  planPath,
  replacePlanSchema,
  snapshotSchema,
} from "wedding-planner-contracts";
import type { StoredWeddingPlan } from "wedding-planner-data";
import type { RuntimeApp } from "./runtime";

const plan = planSchema.clone().openapi("WeddingPlan");

const error = z
  .strictObject({
    error: z.strictObject({
      code: z.enum([
        "invalid_request",
        "authentication_required",
        "access_denied",
        "plan_missing",
        "revision_conflict",
        "request_too_large",
        "song_missing",
        "rate_limited",
        "internal_error",
        "service_unavailable",
      ]),
      message: z.string().optional(),
    }),
  })
  .openapi("Error");

export function content<T extends z.ZodType>(schema: T) {
  return { "application/json": { schema } };
}

const common = {
  path: planPath,
  tags: ["plans"],
  security: [{ sessionCookie: [] }],
};
export const failures = {
  400: { description: "Invalid plan or request.", content: content(error) },
  401: { description: "Sign in again.", content: content(error) },
  403: {
    description:
      "Access denied. X-Wedding-Plan-Access is owner-pending if the owner must sign in first.",
    content: content(error),
  },
  404: { description: "No saved plan.", content: content(error) },
  409: {
    description: "Reload the latest plan before retrying.",
    content: content(error),
  },
  413: { description: "Request exceeds 4 MiB.", content: content(error) },
  500: { description: "Could not process the plan.", content: content(error) },
  503: {
    description: "Storage or sign-in is unavailable.",
    content: content(error),
  },
};
const success = {
  description: "Current owner snapshot.",
  content: content(snapshotSchema.extend({ plan }).openapi("PlanSnapshot")),
};

function snapshot({ id, revision, plan, updatedAt }: StoredWeddingPlan) {
  return { id, revision, plan, updatedAt: updatedAt.toISOString() };
}

export function registerPlanRoutes(app: RuntimeApp) {
  app.openapi(
    createRoute({
      ...common,
      method: "get",
      operationId: "getWeddingPlan",
      description:
        "Read the personal or shared plan for the signed-in account.",
      responses: {
        200: success,
        ...failures,
        404: {
          description:
            "No plan yet. Use the signed-in email for initial creation.",
          content: content(missingPlanSchema.clone().openapi("MissingPlan")),
        },
      },
    }),
    async (c) => {
      const stored = await c.var.plans.load(c.var.ownerId);
      if (!stored)
        return c.json(
          {
            error: { code: "plan_missing" as const },
            ownerEmail: c.var.ownerEmail,
          },
          404,
        );
      return c.json(snapshot(stored), 200);
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "post",
      operationId: "createWeddingPlan",
      description:
        "Create the first plan without overwriting an existing plan.",
      request: {
        body: {
          required: true,
          content: content(createPlanSchema.extend({ plan })),
        },
      },
      responses: { 201: success, ...failures },
    }),
    async (c) => {
      const { plan, expectedEmail } = c.req.valid("json");
      if (expectedEmail !== c.var.ownerEmail)
        return c.json({ error: { code: "access_denied" as const } }, 403);
      return c.json(
        snapshot(await c.var.plans.create(c.var.ownerId, plan)),
        201,
      );
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "put",
      operationId: "replaceWeddingPlan",
      description: "Replace only the previously loaded plan and revision.",
      request: {
        body: {
          required: true,
          content: content(replacePlanSchema.extend({ plan })),
        },
      },
      responses: { 200: success, ...failures },
    }),
    async (c) => {
      const { plan, id, expectedRevision } = c.req.valid("json");
      return c.json(
        snapshot(
          await c.var.plans.update(c.var.ownerId, expectedRevision, plan, id),
        ),
        200,
      );
    },
  );
}
