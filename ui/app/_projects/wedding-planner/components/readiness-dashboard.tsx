"use client";

import {
  BedDouble,
  CheckCircle2,
  ChevronRight,
  Settings2,
  Users,
  Utensils,
} from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import type { ReadinessIssue, WeddingReadiness } from "wedding-planner-domain";
import { readinessOverview } from "../application/readiness";
import type { WeddingPlanDraft } from "../application/types";
import { workflowHref } from "../routes/workflow-paths";
import { WorkflowPage } from "./workflow-patterns";

function IssueLink({ issue }: Readonly<{ issue: ReadinessIssue }>) {
  const guestPrefix = "wedding:guests:";
  const guestId = issue.href.startsWith(guestPrefix)
    ? issue.href.slice(guestPrefix.length)
    : undefined;
  const view = {
    guests: "guests",
    accommodation: "inventory",
    seating: "tables",
  } as const;
  return (
    <Link href={workflowHref(view[issue.area], guestId)}>
      <span>
        <strong>{issue.title}</strong>
        <small>{issue.detail}</small>
      </span>
      <ChevronRight aria-hidden size={16} />
    </Link>
  );
}

function Totals({ report }: Readonly<{ report: WeddingReadiness }>) {
  const { guests, accommodation, seating } = report;
  const totals = [
    {
      view: "guests",
      icon: Users,
      label: "Attending",
      value: guests.attending,
      detail: `${guests.awaiting_response} awaiting reply`,
    },
    {
      view: "inventory",
      icon: BedDouble,
      label: "Need a room",
      value: accommodation.unassigned,
      detail: `${accommodation.conflicts + accommodation.unmet_needs} conflicts or unmet needs`,
    },
    {
      view: "tables",
      icon: Utensils,
      label: "Seated",
      value: `${seating.seated} / ${seating.eligible}`,
      detail: `${seating.unseated} unseated`,
    },
  ] as const;
  return (
    <div className="readiness-totals">
      {totals.map(({ view, label, icon: Icon, value, detail }) => (
        <Link key={view} href={workflowHref(view)}>
          <span>
            <Icon aria-hidden size={16} />
            {label}
          </span>
          <strong>{value}</strong>
          <small>{detail}</small>
        </Link>
      ))}
    </div>
  );
}

export function ReadinessDashboard({
  state,
}: Readonly<{ state: WeddingPlanDraft }>) {
  const today = new Date().toISOString().slice(0, 10);
  const { report, sections } = useMemo(
    () => readinessOverview(state, today),
    [state, today],
  );
  const { name, due_on: due } = report.milestone;
  return (
    <WorkflowPage
      title="Readiness"
      description={due ? `${name} · Due ${due}` : name}
      actions={
        <Link
          className="readiness-settings-link"
          href="/wedding-planner/readiness/settings"
        >
          <Settings2 aria-hidden size={16} />
          Milestone settings
        </Link>
      }
    >
      <Totals report={report} />
      {report.guests.total === 0 && (
        <Link className="readiness-settings-link" href={workflowHref("guests")}>
          Add your first guest <ChevronRight aria-hidden size={16} />
        </Link>
      )}
      {sections.length === 0 && report.guests.total > 0 && (
        <p className="readiness-clear">
          <CheckCircle2 aria-hidden size={20} />
          {report.milestone.check_ids.length
            ? "Ready · All enabled checks are clear."
            : "No checks enabled for this milestone."}
        </p>
      )}
      <IssueGroups sections={sections} />
    </WorkflowPage>
  );
}

function IssueGroups({
  sections,
}: Readonly<{ sections: ReturnType<typeof readinessOverview>["sections"] }>) {
  return sections.map(({ severity, checks }) => (
    <section
      key={severity}
      className="readiness-section"
      aria-labelledby={severity}
    >
      <h2 id={severity}>
        {severity === "warning" ? "Resolve first" : "Follow up"}
      </h2>
      {checks.map(({ id, label, issues }) => (
        <details key={id}>
          <summary>
            <span>{issues.length}</span>
            <strong>{label}</strong>
            <small>
              {issues[0]?.title}
              {issues.length > 1 ? ` +${issues.length - 1} more` : ""}
            </small>
            <ChevronRight aria-hidden size={16} />
          </summary>
          <div>
            {issues.map((issue) => (
              <IssueLink issue={issue} key={issue.id} />
            ))}
          </div>
        </details>
      ))}
    </section>
  ));
}
