import type { JobMoveScenario } from "personal-finance-contracts/job-move-scenarios";
import type {
  HouseholdScenario,
  TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import type { AssetTrackerData } from "./assetTrackerData";
import { AssetTrackerDataError } from "./assetTrackerError";

type JobEvent = Extract<TimelineEvent, { kind: "job" }>;

function matches(
  job: JobMoveScenario,
  event: JobEvent,
  timeline: HouseholdScenario,
  primary: string | undefined,
) {
  return (
    (job.householdMemberId ?? primary) === event.memberId &&
    job.transitionDate === event.date &&
    job.currency === timeline.currency
  );
}

export function linkedJobs(
  timeline: HouseholdScenario,
  jobs: readonly JobMoveScenario[],
  primary = "primary",
) {
  return (timeline.events ?? []).flatMap((event) => {
    if (event.kind !== "job") return [];
    const job = jobs.find((j) => j.id === event.jobId);
    if (!job || !matches(job, event, timeline, primary))
      throw new AssetTrackerDataError(
        `${event.label} · Job changed or missing. Remove it and select the job again.`,
      );
    return [job];
  });
}

// Check all saved views under the workspace lock, including timelines hidden
// by the active member filter. Pay edits can still flow through a valid link.
export function checkTimelineJobChange(
  data: AssetTrackerData,
  id: string,
  replacement?: JobMoveScenario,
) {
  const primary = data.household.members[0]?.id;
  for (const timeline of data.householdScenarios ?? []) {
    const event = timeline.events?.find(
      (e): e is JobEvent => e.kind === "job" && e.jobId === id,
    );
    if (
      event &&
      (!replacement || !matches(replacement, event, timeline, primary))
    )
      throw new AssetTrackerDataError(
        `Remove this job from the saved timeline “${timeline.name}” before deleting it or changing its person, transition date or currency.`,
      );
  }
}
