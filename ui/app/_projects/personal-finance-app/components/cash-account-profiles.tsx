"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatAssetTrackerError } from "../domain";
import type { HouseholdMember } from "../domain/household";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const select = selectAssetTrackerFields(
  "household",
  "cashAccountsByMember",
  "setDefaultCashAccount",
  "localDatasetId",
);
type Tracker = ReturnType<typeof select>;

function useAccountChoice(person: HouseholdMember, tracker: Tracker) {
  const previous = person.defaultCashAccountId ?? null;
  const [choice, setChoice] = useState(previous ?? "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const options = tracker.cashAccountsByMember?.[person.id] ?? [];
  const invalid = choice !== "" && !options.some((o) => o.id === choice);
  async function save() {
    setPending(true);
    setError("");
    try {
      await tracker.setDefaultCashAccount({
        memberId: person.id,
        accountId: choice || null,
        previous,
        localDatasetId: tracker.localDatasetId,
      });
    } catch (cause) {
      setError(formatAssetTrackerError(cause));
    } finally {
      setPending(false);
    }
  }
  return {
    previous,
    choice,
    setChoice,
    error,
    setError,
    pending,
    options,
    invalid,
    save,
  };
}

function AccountChoice({
  person,
  tracker,
}: Readonly<{ person: HouseholdMember; tracker: Tracker }>) {
  const draft = useAccountChoice(person, tracker);
  const { choice, invalid, pending, options, error } = draft;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          <span>Cash account for {person.displayName}</span>
          <select
            className="rounded-md border bg-background p-2"
            disabled={pending}
            value={choice}
            onChange={(event) => {
              draft.setChoice(event.target.value);
              draft.setError("");
            }}
          >
            <option value="">Automatic</option>
            {invalid && (
              <option value={choice} disabled>
                Account unavailable
              </option>
            )}
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} ({o.provider})
              </option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          disabled={invalid || pending || (choice || null) === draft.previous}
          onClick={draft.save}
        >
          Save account
        </Button>
      </div>
      {invalid && (
        <p role="alert">
          This account is unavailable. Automatic selection applies until you
          save a new choice.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function CashAccountProfiles() {
  const tracker = useAssetTracker(select);
  return (
    <section className="space-y-4">
      <h2 className="font-medium">Pay and bills</h2>
      <p className="text-sm text-muted-foreground">
        Choose an open personal or shared GBP cash account for estimated pay and
        mortgage shares. Automatic selection uses a personal current account
        first, then another personal cash account. Recorded payments stay
        unchanged. Close older tabs before saving.
      </p>
      {tracker.household.members.map((person) => (
        <AccountChoice
          key={JSON.stringify([
            tracker.localDatasetId,
            person.id,
            person.defaultCashAccountId,
          ])}
          person={person}
          tracker={tracker}
        />
      ))}
    </section>
  );
}
