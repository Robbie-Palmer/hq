"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { useState } from "react";
import { recoverBrowserBackup } from "../application/download";
import { DataControls } from "./data-controls";
import type { WeddingPlanRouteState } from "./use-wedding-plan";
import {
  WorkflowEmptyState,
  WorkflowErrorState,
  WorkflowLoadingState,
} from "./workflow-patterns";

type StatusProps = Pick<
  WeddingPlanRouteState,
  | "loading"
  | "saving"
  | "failedSave"
  | "exportPlan"
  | "error"
  | "state"
  | "loadSample"
  | "startPlan"
> & { onImport(file: File): Promise<void> };

export function PlanStatus({
  loading,
  saving,
  failedSave,
  exportPlan,
  error,
  state,
  loadSample,
  startPlan,
  onImport,
}: Readonly<StatusProps>) {
  if (loading) return <WorkflowLoadingState />;
  if (!state && error) return <Recovery error={error} onImport={onImport} />;
  if (!state)
    return (
      <WorkflowEmptyState
        title="No plan loaded"
        description="Start a plan in this browser, explore a fictional wedding or import a JSON backup."
        action={
          <>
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
  return (
    <>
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

function Recovery({
  error,
  onImport,
}: Readonly<{ error: string; onImport(file: File): Promise<void> }>) {
  const [recoveryError, setRecoveryError] = useState("");
  return (
    <div className="grid gap-3">
      <WorkflowErrorState
        message={error}
        onRetry={() => window.location.reload()}
      />
      <p>Keep a copy of the original file before importing a replacement.</p>
      <Button
        variant="outline"
        onClick={() => {
          try {
            recoverBrowserBackup();
            setRecoveryError("");
          } catch {
            setRecoveryError("The browser copy could not be downloaded.");
          }
        }}
      >
        Download original browser copy
      </Button>
      {recoveryError && <p role="alert">{recoveryError}</p>}
      <DataControls hasData={false} onImport={onImport} onExport={() => {}} />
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
        } catch {
          setError(
            "Could not create a browser plan. Check browser storage and try again.",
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
