"use client";

import { format } from "date-fns";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AssetTrackerCommandError } from "../domain/assetTrackerCommands";
import type { Household, HouseholdMember } from "../domain/household";
import { ageInMonth, validBirthMonth } from "../domain/profileAge";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const select = selectAssetTrackerFields(
  "household",
  "localDatasetId",
  "setBirthMonth",
);
const months = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, "0"),
  name: format(new Date(2000, index, 1), "MMMM"),
}));

function useBirthMonthDraft(
  person: HouseholdMember,
  save: ReturnType<typeof select>["setBirthMonth"],
  localDatasetId: string | undefined,
) {
  const [year, setYear] = useState(person.birthMonth?.slice(0, 4) ?? "");
  const [month, setMonth] = useState(person.birthMonth?.slice(5) ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const birthMonth = year || month ? `${year}-${month}` : null;
  const valid = validBirthMonth(birthMonth, todayIsoDate());
  const expectedBirthMonth = person.birthMonth ?? null;
  const changed = birthMonth !== expectedBirthMonth;
  async function submit() {
    if (!valid || !changed || pending) return;
    setPending(true);
    setError("");
    try {
      await save({
        memberId: person.id,
        birthMonth,
        expectedBirthMonth,
        localDatasetId,
      });
    } catch (cause) {
      setError(
        cause instanceof AssetTrackerCommandError &&
          cause.code === "SNAPSHOT_LOCK_UNAVAILABLE"
          ? "Saving a birth month requires a browser with Web Locks to prevent conflicting edits."
          : "Could not save the birth month. Reload and check the latest profile before trying again.",
      );
    } finally {
      setPending(false);
    }
  }
  return {
    year,
    setYear,
    month,
    setMonth,
    pending,
    error,
    valid,
    changed,
    submit,
  };
}

function BirthMonthFields({
  name,
  draft,
  help,
}: Readonly<{
  name: string;
  draft: ReturnType<typeof useBirthMonthDraft>;
  help: string;
}>) {
  const description = draft.valid ? undefined : help;
  return (
    <>
      <select
        aria-label={`${name} birth month`}
        aria-invalid={!draft.valid}
        aria-describedby={description}
        value={draft.month}
        disabled={draft.pending}
        onChange={(e) => draft.setMonth(e.target.value)}
        className="h-9 rounded-md border bg-background px-2"
      >
        <option value="">Month</option>
        {months.map(({ name, value }) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
      <Input
        aria-label={`${name} birth year`}
        aria-invalid={!draft.valid}
        aria-describedby={description}
        value={draft.year}
        disabled={draft.pending}
        inputMode="numeric"
        placeholder="YYYY"
        maxLength={4}
        className="w-20"
        onChange={(e) => draft.setYear(e.target.value.replace(/\D/g, ""))}
      />
    </>
  );
}

function ProfileEditor({
  person,
  save,
  localDatasetId,
}: Readonly<{
  person: HouseholdMember;
  save: ReturnType<typeof select>["setBirthMonth"];
  localDatasetId: string | undefined;
}>) {
  const draft = useBirthMonthDraft(person, save, localDatasetId);
  const help = useId();
  return (
    <form
      aria-label={`${person.displayName} birth details`}
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void draft.submit();
      }}
    >
      <strong className="w-full sm:w-32">{person.displayName}</strong>
      <BirthMonthFields name={person.displayName} draft={draft} help={help} />
      <Button
        size="sm"
        disabled={!draft.changed || !draft.valid || draft.pending}
        type="submit"
      >
        {draft.pending ? "Saving…" : "Save"}
      </Button>
      <Button
        type="button"
        variant="ghost"
        disabled={draft.pending || (!draft.year && !draft.month)}
        size="sm"
        onClick={() => {
          draft.setYear("");
          draft.setMonth("");
        }}
      >
        Clear
      </Button>
      {draft.error && <p role="alert">{draft.error}</p>}
      {!draft.valid && (
        <p id={help} className="text-xs text-muted-foreground">
          Enter a month and four-digit year within the last 120 years, or clear
          both fields.
        </p>
      )}
    </form>
  );
}

export function ProfileAges() {
  const { household, localDatasetId, setBirthMonth } = useAssetTracker(select);
  return (
    <section
      id="profile-ages"
      className="scroll-mt-16 space-y-3 rounded-lg border p-4 text-sm"
    >
      <h2 className="font-semibold">Birth months</h2>
      <p className="text-muted-foreground">
        Add a month and year to show estimated ages at financial independence.
        Ages change at the start of the birth month. To remove a saved date,
        select Clear and then Save.
      </p>
      {household.members.map((person) => (
        <ProfileEditor
          key={JSON.stringify([localDatasetId, person.id, person.birthMonth])}
          person={person}
          save={setBirthMonth}
          localDatasetId={localDatasetId}
        />
      ))}
    </section>
  );
}

export function usePlanningPerson(household?: Household) {
  const [id, setId] = useState("");
  const scope = household?.activeScope;
  const members = household?.members ?? [];
  const person =
    members.find(
      (m) => m.id === (scope?.kind === "member" ? scope.memberId : id),
    ) ?? members[0];
  const birth = person?.birthMonth;
  const age = String(ageInMonth(birth, todayIsoDate()) ?? "");
  const picker = (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {scope?.kind === "household" && members.length > 1 && (
        <label>
          Show ages for{" "}
          <select
            className="rounded-md border bg-background px-2 py-1"
            value={person?.id}
            onChange={(e) => setId(e.target.value)}
          >
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
        </label>
      )}
      <a
        className="text-xs underline"
        href="/assettracker/settings#profile-ages"
      >
        {birth
          ? "Edit birth month in Settings"
          : "Add birth month and year in Settings to show ages"}
      </a>
    </div>
  );
  return { person, age, picker };
}
