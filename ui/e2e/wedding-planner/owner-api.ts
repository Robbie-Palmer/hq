import { expect, type Page } from "@playwright/test";
import type { WeddingPlan } from "wedding-planner-domain";

// Static UI workflows use the same create-once and revision checks as the
// Worker. database.spec.ts exercises real sessions and PostgreSQL separately.
export async function mockOwnerApi(page: Page, initial?: object) {
  let saved = initial;
  let revision = initial ? 1 : 0;
  const id = crypto.randomUUID();
  const ownerEmail = "owner@example.test";
  const api = {
    offline: false,
    get revision() {
      return revision;
    },
    get plan() {
      return structuredClone(saved) as WeddingPlan;
    },
    replace(plan: WeddingPlan) {
      saved = plan;
      revision++;
    },
  };
  await page.route("**/api/wedding-plans/v1/plan", async (route) => {
    const request = route.request();
    if (api.offline) return route.fulfill({ status: 503, json: {} });
    if (request.method() === "POST") {
      expect(revision).toBe(0);
      expect(request.postDataJSON().expectedEmail).toBe(ownerEmail);
      api.replace(request.postDataJSON().plan);
    } else if (request.method() === "PUT") {
      const body = request.postDataJSON();
      expect(body.id).toBe(id);
      expect(body.expectedRevision).toBe(revision);
      api.replace(body.plan);
    } else expect(request.method()).toBe("GET");
    if (!saved)
      return route.fulfill({
        status: 404,
        json: { error: { code: "plan_missing" }, ownerEmail },
      });
    return route.fulfill({
      status: request.method() === "POST" ? 201 : 200,
      json: { id, plan: saved, revision, updatedAt: new Date().toISOString() },
    });
  });
  return api;
}
