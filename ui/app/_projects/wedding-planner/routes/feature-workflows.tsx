"use client";

import { Button } from "@hq/ui/button";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useRef, useState } from "react";
import type { PlannerApplication } from "../application/application";
import type { TableAllocation, WeddingPlanDraft } from "../application/types";
import { DataControls } from "../components/data-controls";
import { MilestoneSettings } from "../components/milestone-settings";
import { usePlanSession } from "../components/plan-session";
import { PlanStatus, StartPlan } from "../components/plan-status";
import { PlaylistEditor } from "../components/playlist-editor";
import { ReadinessDashboard } from "../components/readiness-dashboard";
import { ServerTransfer } from "../components/server-transfer";
import { TableEditor } from "../components/table-editor";
import { useWeddingPlan } from "../components/use-wedding-plan";
import {
  WorkflowDataTable,
  WorkflowErrorState,
  WorkflowFormSection,
  WorkflowPage,
} from "../components/workflow-patterns";
import { workflowHref } from "./workflow-paths";

function RouteMain({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <main id="wedding-planner-content" className="editor-main">
      {children}
    </main>
  );
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

function ExportContentsTable({ state }: Readonly<{ state: WeddingPlanDraft }>) {
  return (
    <WorkflowDataTable caption="Data included in the current backup">
      <thead>
        <tr>
          <th scope="col">Workflow</th>
          <th scope="col">Current data</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Guests</th>
          <td>{state.guests.length} records</td>
        </tr>
        <tr>
          <th scope="row">Accommodation</th>
          <td>{state.inventory?.properties.length ?? 0} properties</td>
        </tr>
        <tr>
          <th scope="row">Seating</th>
          <td>{state.table_plan ? "Configured" : "Not configured"}</td>
        </tr>
        <tr>
          <th scope="row">Music</th>
          <td>{state.playlist ? "Included" : "Not started"}</td>
        </tr>
      </tbody>
    </WorkflowDataTable>
  );
}

export function ReadinessWorkflow({
  settings = false,
}: Readonly<{ settings?: boolean }>) {
  const plan = useWeddingPlan();
  return (
    <RouteMain>
      <PlanStatus {...plan} onImport={plan.importPlan} />
      {plan.state &&
        (settings ? (
          <WorkflowPage
            title="Milestone settings"
            actions={
              <Link href={workflowHref("readiness")}>Back to readiness</Link>
            }
          >
            <MilestoneSettings state={plan.state} onUpdate={plan.update} />
          </WorkflowPage>
        ) : (
          <ReadinessDashboard state={plan.state} />
        ))}
    </RouteMain>
  );
}

export function MusicWorkflow() {
  const plan = useWeddingPlan();
  return (
    <RouteMain>
      <PlanStatus {...plan} onImport={plan.importPlan} />
      {plan.state && (
        <PlaylistEditor playlist={plan.state.playlist} onUpdate={plan.update} />
      )}
    </RouteMain>
  );
}

function SavedSeating({
  state,
  open,
}: Readonly<{
  state: WeddingPlanDraft;
  open(allocation: TableAllocation): void;
}>) {
  const plan = state.table_plan;
  const chosen = plan?.saved_plans?.find(
    (item) =>
      item.id === plan.chosen_plan_id && item.event_id === plan.event_id,
  );
  if (!chosen) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <Button variant="outline" onClick={() => open(chosen.allocation)}>
        Open saved plan · {chosen.name}
      </Button>
      <span className="editor-hint">Recalculate to include later changes.</span>
    </div>
  );
}

export function SeatingWorkflow({
  application,
}: Readonly<{ application?: PlannerApplication }>) {
  const plan = useWeddingPlan(application);
  const [allocation, setAllocation] = useState<TableAllocation | null>(null);
  const [busy, setBusy] = useState(false);
  const [calculationError, setCalculationError] = useState("");
  const calculationRevision = useRef(0);

  function update(
    change: (draft: WeddingPlanDraft) => void,
    layoutOnly = false,
  ) {
    if (!layoutOnly) {
      calculationRevision.current += 1;
      setAllocation(null);
      setCalculationError("");
    }
    plan.update(change);
  }

  async function calculate() {
    if (!plan.state) return;
    const revision = calculationRevision.current;
    setBusy(true);
    setCalculationError("");
    try {
      await plan.flush();
      const result = await plan.application.calculateTables(plan.state);
      if (calculationRevision.current === revision) setAllocation(result);
    } catch (cause) {
      setCalculationError(errorMessage(cause, "Could not calculate tables"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <RouteMain>
      <PlanStatus {...plan} onImport={plan.importPlan} />
      {plan.state && !allocation && !busy && (
        <SavedSeating state={plan.state} open={setAllocation} />
      )}
      {calculationError && <WorkflowErrorState message={calculationError} />}
      {plan.state && (
        <TableEditor
          state={plan.state}
          allocation={allocation}
          onLayoutUpdate={(change) => update(change, true)}
          busy={busy}
          onUpdate={update}
          onCalculate={calculate}
        />
      )}
    </RouteMain>
  );
}

function ReplaceSample({
  startPlan,
}: Readonly<{ startPlan(hosts: string[]): Promise<void> }>) {
  const session = usePlanSession();
  if (session?.server) return null;
  return (
    <details className="my-4">
      <summary className="cursor-pointer">
        Start fresh after exploring the sample
      </summary>
      <p className="my-3">
        Export a backup above to keep any changes to the sample.
      </p>
      <StartPlan
        onStart={async (hosts) => {
          if (
            window.confirm(
              "Replace the sample and all its changes with a new browser plan?",
            )
          )
            await startPlan(hosts);
        }}
      />
    </details>
  );
}

export function ExportsWorkflow() {
  const plan = useWeddingPlan();
  return (
    <RouteMain>
      <PlanStatus {...plan} onImport={plan.importPlan} />
      <WorkflowPage
        title="Exports"
        description="Move the private plan between browsers or prepare a handoff from the workflow that owns it."
      >
        <ServerTransfer plan={plan} />
        {plan.state && (
          <>
            <WorkflowFormSection
              title="Plan backup"
              description="The JSON backup contains the current guest, accommodation, seating, readiness, and music data."
            >
              <DataControls
                hasData
                onImport={plan.importPlan}
                onExport={plan.exportPlan}
              />
            </WorkflowFormSection>
            {plan.state.sample_plan === true && (
              <ReplaceSample startPlan={plan.startPlan} />
            )}
            <ExportContentsTable state={plan.state} />
            <p className="editor-hint mt-5">
              Venue, caterer, floor-plan, and DJ files stay with the seating and
              music workflows that produce them.{" "}
              <ArrowRight aria-hidden="true" size={14} />
            </p>
          </>
        )}
      </WorkflowPage>
    </RouteMain>
  );
}
