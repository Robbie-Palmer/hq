"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import type {
  ChecklistStatus,
  PlanningCase,
  PlanningChecklistItem,
} from "planning-case-domain";
import { useState } from "react";
import { useAssetTracker } from "./asset-tracker-provider";
import { CompoundGrowthPlanner } from "./compound-growth-planner";
import { EmergencyFundPlanner } from "./emergency-fund-planner";
import { PensionTrials } from "./pension-estimates";
import { PortfolioGoal } from "./portfolio-goal";
import { RetirementStressPlanner } from "./retirement-stress-planner";
import { WorkspaceViews } from "./workspace-views";

const checklistStatuses: Array<{
  value: ChecklistStatus;
  label: string;
}> = [
  { value: "not_started", label: "Not started" },
  { value: "in_progress", label: "In progress" },
  { value: "blocked", label: "Blocked" },
  { value: "complete", label: "Complete" },
  { value: "not_applicable", label: "Not applicable" },
];

type StatusUpdate = (itemId: string, status: ChecklistStatus) => void;

function checklistScheduleLabel(item: PlanningChecklistItem): string {
  if (item.schedule?.kind === "due_date")
    return ` · Due ${item.schedule.dueDate}`;
  if (item.schedule?.kind === "date_range")
    return ` · ${item.schedule.startsOn} to ${item.schedule.endsOn}`;
  return "";
}

function ChecklistItem({
  item,
  updateStatus,
}: Readonly<{
  item: PlanningChecklistItem;
  updateStatus: StatusUpdate;
}>) {
  const schedule = checklistScheduleLabel(item);
  return (
    <li
      className="grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_11rem] sm:items-center"
      id={`task-${item.id}`}
    >
      <div className="min-w-0">
        <p className="font-medium">{item.title}</p>
        <p className="text-sm text-muted-foreground">
          {item.owner}
          {schedule}
        </p>
      </div>
      <label className="grid gap-1 text-sm">
        <span className="sr-only">Status for {item.title}</span>
        <select
          aria-label={`Status for ${item.title}`}
          className="h-9 rounded-md border border-input bg-background px-3"
          onChange={(event) =>
            updateStatus(item.id, event.target.value as ChecklistStatus)
          }
          value={item.status}
        >
          {checklistStatuses.map((status) => (
            <option key={status.value} value={status.value}>
              {status.label}
            </option>
          ))}
        </select>
      </label>
    </li>
  );
}

function PlanningCaseChecklist({
  planningCase,
  updateStatus,
}: Readonly<{
  planningCase: PlanningCase;
  updateStatus: StatusUpdate;
}>) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="font-semibold">{planningCase.name}</h3>
        {planningCase.targetDate ? (
          <p className="text-sm text-muted-foreground">
            Target date: {planningCase.targetDate}
          </p>
        ) : null}
      </div>
      {planningCase.checklistItems.length ? (
        <ul className="divide-y rounded-lg border">
          {planningCase.checklistItems.map((item) => (
            <ChecklistItem
              key={item.id}
              item={item}
              updateStatus={updateStatus}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No checklist tasks yet.</p>
      )}
    </section>
  );
}

function PlanningCaseChecklists() {
  const { planningCases, setPlanningChecklistItemStatus } = useAssetTracker(
    ({ planningCases, setPlanningChecklistItemStatus }) => ({
      planningCases,
      setPlanningChecklistItemStatus,
    }),
  );
  const [error, setError] = useState<string | null>(null);
  if (!planningCases?.length)
    return (
      <p>
        Create a planning case under Decisions → Forecast inputs to track its
        tasks here.
      </p>
    );
  const updateStatus =
    (planningCaseId: string): StatusUpdate =>
    async (itemId, status) => {
      setError(null);
      try {
        await setPlanningChecklistItemStatus({
          planningCaseId,
          itemId,
          status,
          changedBy: "asset-tracker-ui",
        });
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : "Could not update the task",
        );
      }
    };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Planning checklists</CardTitle>
        <CardDescription>
          Track the dated work behind larger financial plans.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        {planningCases.map((planningCase) => (
          <PlanningCaseChecklist
            key={planningCase.id}
            planningCase={planningCase}
            updateStatus={updateStatus(planningCase.id)}
          />
        ))}
      </CardContent>
    </Card>
  );
}

export function PlanningRoute() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">
          Financial independence
        </h1>
        <p className="text-lg text-muted-foreground">
          Track your FI target, runway, planned spending, and portfolio growth.
        </p>
      </div>
      <WorkspaceViews
        label="FI planning tools"
        views={[
          {
            id: "fi-results",
            label: "FI target",
            content: <PortfolioGoal showIncomeTools={false} section="target" />,
          },
          {
            id: "spending",
            label: "Spending",
            content: (
              <PortfolioGoal showIncomeTools={false} section="spending" />
            ),
          },
          {
            id: "runway",
            label: "Runway",
            content: <PortfolioGoal showIncomeTools={false} section="runway" />,
          },
          {
            id: "reserves",
            label: "Emergency fund",
            content: <EmergencyFundPlanner />,
          },
          { id: "growth", label: "Growth", content: <CompoundGrowthPlanner /> },
          {
            id: "monthly-saving",
            label: "Retirement",
            content: <RetirementStressPlanner />,
          },
          { id: "pensions", label: "Pensions", content: <PensionTrials /> },
          {
            id: "checklists",
            label: "Checklists",
            content: <PlanningCaseChecklists />,
          },
        ]}
      />
    </div>
  );
}
