import type { WeddingPlanRepository } from "wedding-planner-domain";
import {
  decodeWeddingPlan,
  encodeWeddingPlan,
} from "../application/plan-codec";

export function testPlanRepository(): WeddingPlanRepository {
  let saved: string | null = null;
  return {
    async load() {
      return saved === null ? null : decodeWeddingPlan(saved);
    },
    async save(plan) {
      saved = encodeWeddingPlan(plan);
    },
  };
}
