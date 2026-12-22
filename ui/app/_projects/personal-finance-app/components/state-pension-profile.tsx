"use client";

import {
  type SavedStatePension,
  SavedStatePensionSchema,
} from "personal-finance-contracts/state-pension";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AssetTrackerCommandError } from "../domain/assetTrackerCommands";
import { type HouseholdMember, sameStatePension } from "../domain/household";
import type { PensionEvidence } from "../domain/pensionEvidence";
import { formatAccountCurrency, todayIsoDate } from "../lib";

function forecastMethod(saved?: SavedStatePension) {
  if (saved?.qualifyingYears == null) return "fixed";
  return saved.accruedNet == null ? "years" : "earlier";
}

function initialDraft(saved?: SavedStatePension) {
  const method = forecastMethod(saved);
  const fixed = method === "fixed";
  const amount = String(saved?.annualNet ?? "");
  return {
    method,
    fixed: fixed ? amount : "",
    full: fixed ? "" : amount,
    years: String(saved?.qualifyingYears ?? ""),
    accrued: String(saved?.accruedNet ?? ""),
    startDate: saved?.startDate ?? "",
    asOfDate: saved?.asOfDate ?? todayIsoDate(),
    source: saved?.source ?? "",
  };
}
type Draft = ReturnType<typeof initialDraft>;

function parseDraft(draft: Draft) {
  const fixed = draft.method === "fixed";
  const earlier = draft.method === "earlier";
  if (
    (!fixed && !draft.years) ||
    (earlier && !draft.accrued) ||
    draft.asOfDate > todayIsoDate()
  )
    return;
  return SavedStatePensionSchema.safeParse({
    startDate: draft.startDate,
    asOfDate: draft.asOfDate,
    source: draft.source,
    annualNet: Number(fixed ? draft.fixed : draft.full),
    qualifyingYears: fixed ? undefined : Number(draft.years),
    accruedNet: earlier ? Number(draft.accrued) : undefined,
  }).data;
}

type FieldProps = Readonly<{
  draft: Draft;
  change: (key: keyof Draft, value: string) => void;
}>;

function ForecastFields({ draft, change }: FieldProps) {
  const id = useId();
  function field(
    key: keyof Draft,
    label: string,
    type = "number",
    max?: number | string,
  ) {
    const step = key === "years" ? 1 : 0.01;
    const fieldId = `${id}-${key}`;
    return (
      <label className="grid min-w-0 gap-1 text-xs" htmlFor={fieldId}>
        {label}
        <Input
          id={fieldId}
          type={type}
          value={draft[key]}
          required
          min={type === "number" ? 0 : undefined}
          step={type === "number" ? step : undefined}
          max={max}
          maxLength={type === "text" ? 120 : undefined}
          onChange={(event) => change(key, event.target.value)}
        />
      </label>
    );
  }
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
        <span>State Pension</span>
        <select
          id={id}
          className="h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
          value={draft.method}
          onChange={(event) => change("method", event.target.value)}
        >
          <option value="fixed">Personal forecast</option>
          <option value="years">NI record from April 2016</option>
          <option value="earlier">NI record before April 2016</option>
        </select>
      </label>
      {draft.method === "fixed"
        ? field("fixed", "State Pension net per year (£)")
        : field("full", "Full rate after tax per year (£)")}
      {field("startDate", "First pension payment", "date")}
      {field("source", "Forecast source", "text")}
      {field("asOfDate", "Forecast date", "date", todayIsoDate())}
      {draft.method !== "fixed" &&
        field("years", "Qualifying years already secured", "number", 60)}
      {draft.method === "earlier" &&
        field("accrued", "Earned to date, net per year (£)")}
    </div>
  );
}

type Save = (forecast: SavedStatePension | null) => Promise<void>;

function useForecastSave(save: Save) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function commit(value: SavedStatePension | null) {
    setPending(true);
    setError("");
    try {
      await save(value);
    } catch (cause) {
      setError(
        cause instanceof AssetTrackerCommandError &&
          cause.code === "SNAPSHOT_LOCK_UNAVAILABLE"
          ? "Saving a State Pension forecast requires a browser with Web Locks to prevent conflicting edits."
          : "Could not save the State Pension forecast. Reload and check the latest profile before trying again.",
      );
    } finally {
      setPending(false);
    }
  }
  return { pending, error, commit };
}

function RemoveForecast({
  confirmRemoval,
  onRemove,
  onCancel,
}: Readonly<{
  confirmRemoval: boolean;
  onRemove: () => void;
  onCancel: () => void;
}>) {
  return (
    <>
      <Button variant="outline" size="sm" type="button" onClick={onRemove}>
        {confirmRemoval ? "Confirm removal" : "Remove forecast"}
      </Button>
      {confirmRemoval && (
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </>
  );
}

function ForecastEditor({
  person,
  save,
}: Readonly<{ person: HouseholdMember; save: Save }>) {
  const saved = person.statePension;
  const [draft, setDraft] = useState(() => initialDraft(saved));
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const forecast = parseDraft(draft);
  const changed = forecast && !sameStatePension(forecast, saved);
  const { pending, error, commit } = useForecastSave(save);
  const label = forecast && !changed ? "Saved" : "Save forecast";
  return (
    <form
      aria-label={`${person.displayName} State Pension forecast`}
      className="pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !pending) void commit(forecast);
      }}
    >
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        <ForecastFields
          draft={draft}
          change={(key, value) => {
            setConfirmRemoval(false);
            setDraft({ ...draft, [key]: value });
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" type="submit" disabled={!changed}>
            {pending ? "Saving…" : label}
          </Button>
          {saved && (
            <RemoveForecast
              confirmRemoval={confirmRemoval}
              onRemove={() =>
                confirmRemoval ? void commit(null) : setConfirmRemoval(true)
              }
              onCancel={() => setConfirmRemoval(false)}
            />
          )}
          {!forecast && (
            <span className="text-xs text-muted-foreground">
              Complete all fields. Use a positive annual amount and a forecast
              date up to today.
            </span>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </form>
  );
}

function forecastSummary(saved?: SavedStatePension) {
  if (!saved) return "Add State Pension forecast";
  const amount =
    saved.qualifyingYears == null
      ? `${formatAccountCurrency(saved.annualNet, "GBP")} per year after tax`
      : `${saved.qualifyingYears} NI years`;
  return `${amount} from ${saved.startDate}`;
}

const sources = {
  salary: "Salary history",
  income: "Income receipts only",
  partial: "Below the threshold, excluded",
};

function PayEvidence({ evidence }: Readonly<{ evidence: PensionEvidence }>) {
  return (
    <div className="mt-3 space-y-2 rounded-md bg-muted p-3">
      <p className="font-medium">
        Estimated NI years from pay history · {evidence.qualifyingYears}
      </p>
      <ul className="list-inside list-disc">
        {evidence.years.map(({ year, basis }) => (
          <li key={year}>
            {year} · {sources[basis]}
          </li>
        ))}
      </ul>
      <p>
        We check completed tax years from April 2016 against National Insurance
        earnings limits. We use the highest UK annual salary covering each full
        tax month. We check personal GBP receipts separately because they may
        include the same pay or other income. Salary sacrifice, missing pay, NI
        credits and earlier years can change the result.
      </p>
      <p>
        <a
          className="underline"
          href="https://www.gov.uk/check-national-insurance-record"
          target="_blank"
          rel="noreferrer"
        >
          Check your National Insurance record
        </a>{" "}
        for confirmed years before saving a forecast.
      </p>
    </div>
  );
}

export function StatePensionProfile({
  person,
  evidence,
  save,
}: Readonly<{
  person: HouseholdMember;
  evidence?: PensionEvidence;
  save: Save;
}>) {
  return (
    <details className="border-t py-2">
      <summary className="cursor-pointer font-medium">
        {person.displayName} · {forecastSummary(person.statePension)}
      </summary>
      {evidence && <PayEvidence evidence={evidence} />}
      <ForecastEditor
        key={JSON.stringify(person.statePension)}
        person={person}
        save={save}
      />
    </details>
  );
}
