import {
  buildWeddingReadiness,
  type ReadinessCheckId,
  type ReadinessIssue,
} from "wedding-planner-domain";
import { canonicalWeddingPlan } from "./queries";
import type { WeddingPlanDraft } from "./types";

export const checkLabels: Record<ReadinessCheckId, string> = {
  accommodation_bookings: "Bookings and payments",
  accommodation: "Accommodation allocation",
  seating: "Seating plan",
  guest_responses: "Guest responses",
  guest_metadata: "Required guest details",
  guest_follow_up: "Guest follow-up",
  seating_exports: "Seating exports",
};

export function readinessOverview(state: WeddingPlanDraft, today: string) {
  const report = buildWeddingReadiness(canonicalWeddingPlan(state), today);
  const groups = new Map<string, ReadinessIssue[]>();
  for (const issue of report.issues) {
    const key = `${issue.severity}:${issue.check_id}`;
    const group = groups.get(key);
    if (group) group.push(issue);
    else groups.set(key, [issue]);
  }
  const sections = (["warning", "attention"] as const).flatMap((severity) => {
    const checks = Object.entries(checkLabels).flatMap(([id, label]) => {
      const issues = groups.get(`${severity}:${id}`);
      return issues ? [{ id, label, issues }] : [];
    });
    return checks.length ? [{ severity, checks }] : [];
  });
  return { report, sections };
}
