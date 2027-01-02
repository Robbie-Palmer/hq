"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { useState } from "react";
import { DataControls } from "./data-controls";
import type { WeddingPlanRouteState } from "./use-wedding-plan";
import {
  WorkflowEmptyState,
  WorkflowErrorState,
  WorkflowLoadingState,
} from "./workflow-patterns";

type EmptyPlanProps = Pick<
  WeddingPlanRouteState,
  "shared" | "saving" | "error" | "loadSample" | "startPlan"
> & { onImport(file: File): Promise<void> };

type StatusProps = EmptyPlanProps &
  Pick<
    WeddingPlanRouteState,
    "loading" | "state" | "failedSave" | "exportPlan"
  >;

function EmptyPlan({
  shared,
  saving,
  error,
  loadSample,
  startPlan,
  onImport,
}: Readonly<EmptyPlanProps>) {
  return (
    <WorkflowEmptyState
      title="No plan loaded"
      description={
        shared
          ? "You and your partner share this plan. Either of you can start it. Refresh if your partner has already started."
          : "Start a plan, try a fictional wedding or import a JSON backup. Changes save to your account."
      }
      action={
        <>
          {error && <WorkflowErrorState message={error} />}
          <StartPlan onStart={startPlan} />
          <Button
            className="mb-4"
            variant="outline"
            onClick={loadSample}
            disabled={saving}
          >
            Use sample plan
          </Button>
          <DataControls
            hasData={false}
            onImport={onImport}
            onExport={() => {}}
          />
        </>
      }
    />
  );
}

export function PlanStatus(props: Readonly<StatusProps>) {
  const { loading, state, shared, saving, failedSave, exportPlan, error } =
    props;
  if (loading) return <WorkflowLoadingState />;
  if (!state) return <EmptyPlan {...props} />;

  return (
    <>
      {shared && (
        <div className="editor-hint mb-4 flex flex-wrap items-center gap-2">
          <span>Shared plan · Refresh to see your partner’s changes.</span>
          <Button
            variant="outline"
            size="sm"
            disabled={saving || !!failedSave}
            onClick={() => window.location.reload()}
          >
            Refresh plan
          </Button>
        </div>
      )}
      {failedSave && (
        <SaveFailure failedSave={failedSave} exportPlan={exportPlan} />
      )}
      {error && error !== failedSave?.message && (
        <WorkflowErrorState message={error} />
      )}
      {saving && <output>Saving changes…</output>}
      {state.sample_plan === true && (
        <output className="editor-hint mb-5 block">
          Sample plan · {state.guests.length} fictional guests
        </output>
      )}
    </>
  );
}

function SaveFailure({
  failedSave,
  exportPlan,
}: Readonly<{
  failedSave: NonNullable<StatusProps["failedSave"]>;
  exportPlan(): void;
}>) {
  return (
    <div role="alert" className="workflow-state workflow-error">
      <div>
        <strong>Changes not saved</strong>
        <p>{failedSave.message}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={exportPlan}>
            Download unsaved draft
          </Button>
          {failedSave.retry && (
            <Button type="button" onClick={failedSave.retry}>
              Retry save
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function StartPlan({
  onStart,
}: Readonly<{ onStart(hosts: string[]): Promise<void> }>) {
  const [error, setError] = useState("");
  return (
    <form
      className="grid gap-3 mb-5"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const hosts = form.getAll("host").map((value) => String(value).trim());
        if (hosts.some((name) => !name)) {
          setError("Enter both names to start.");
          return;
        }
        try {
          await onStart(hosts);
        } catch (cause) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not create your plan. Try again.",
          );
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor="first-partner">
          First partner
          <Input id="first-partner" name="host" required autoComplete="off" />
        </label>
        <label htmlFor="second-partner">
          Second partner
          <Input id="second-partner" name="host" required autoComplete="off" />
        </label>
      </div>
      <Button type="submit">Start a new plan</Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
