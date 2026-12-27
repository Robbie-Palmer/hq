"use client";
import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  type HouseholdScenario,
  HouseholdScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import { useId, useState } from "react";
import { formatAssetTrackerError } from "../domain/assetTrackerCommands";
import {
  fresh,
  type ScenarioInput,
  type ScenarioTracker,
} from "./scenario-plan";
import { selection } from "./tradeoff-fields";

export function useTimelineDraft(
  input: ScenarioInput,
  tracker: ScenarioTracker,
) {
  const saved = tracker.householdScenarios;
  const [active, setActive] = useState<HouseholdScenario | undefined>(
    () => saved[0],
  );
  // A copy inherits saved event dates but must never overwrite its source.
  const [source, setSource] = useState(active);
  const [newId, setNewId] = useState(() => crypto.randomUUID());
  const [edits, setEdits] = useState<HouseholdScenario>();
  // New timelines follow the forecast until the first edit. Retain the exact
  // saved record the user opened for conflict detection on write.
  const defaults = fresh(input, tracker, newId);
  const initial = active ?? defaults;
  const draft = edits ?? initial;
  const missing = defaults.members.filter(
    (person) => !draft.members.some((m) => m.memberId === person.memberId),
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const dirty = !!edits && JSON.stringify(draft) !== JSON.stringify(initial);
  function set(value?: HouseholdScenario) {
    setEdits(value);
    setNotice("");
    setError("");
  }
  function load(previous?: HouseholdScenario, copy?: HouseholdScenario) {
    setActive(previous);
    if (!copy) setSource(previous);
    if (!previous) setNewId(crypto.randomUUID());
    set(copy);
  }
  function open(value?: HouseholdScenario) {
    if (!dirty || window.confirm("Discard unsaved changes to this timeline?"))
      load(value);
  }
  async function persist(remove = false) {
    if (
      remove &&
      !window.confirm(
        "Delete this saved timeline? Other timelines that compare against it will switch to the same plan without events or a monthly split.",
      )
    )
      return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const scenario = remove
        ? undefined
        : HouseholdScenarioSchema.parse(draft);
      await tracker.saveHouseholdScenario({
        localDatasetId: tracker.localDatasetId,
        previous: active,
        scenario,
      });
      load(scenario);
      setNotice(remove ? "Timeline deleted." : "Timeline saved.");
    } catch (cause) {
      setError(formatAssetTrackerError(cause));
    } finally {
      setBusy(false);
    }
  }
  return {
    active,
    source,
    addMissing: missing.length
      ? () => set({ ...draft, members: [...draft.members, ...missing] })
      : undefined,
    draft,
    endDate: input.endDate,
    set,
    dirty,
    busy,
    notice,
    error,
    open,
    persist,
    saved,
    copyFrom: (value: HouseholdScenario) => load(undefined, value),
    copy: () =>
      load(undefined, {
        ...draft,
        id: crypto.randomUUID(),
        name: `${draft.name.slice(0, 113)} (copy)`,
        compareId: active?.id,
      }),
  };
}
type Controls = ReturnType<typeof useTimelineDraft>;
function TimelineSelect({ editor: e }: Readonly<{ editor: Controls }>) {
  const id = useId();
  return (
    <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
      <span>Saved timeline</span>
      <select
        id={id}
        className={selection}
        value={e.active?.id ?? ""}
        onChange={(event) =>
          e.open(e.saved.find((s) => s.id === event.target.value))
        }
      >
        <option value="">New timeline</option>
        {e.active && !e.saved.some((s) => s.id === e.active?.id) && (
          <option value={e.active.id}>{e.active.name} (unavailable)</option>
        )}
        {e.saved.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}
function ComparisonSelect({ editor: e }: Readonly<{ editor: Controls }>) {
  const id = useId();
  const options = e.saved.filter((s) => s.id !== e.draft.id);
  return (
    <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
      <span>Compare against</span>
      <select
        id={id}
        className={selection}
        value={e.draft.compareId ?? ""}
        onChange={(event) =>
          e.set({ ...e.draft, compareId: event.target.value || undefined })
        }
      >
        <option value="">
          {"Same plan without events" +
            (e.draft.savings ? " or monthly split" : "")}
        </option>
        {e.draft.compareId !== undefined &&
          !options.some((s) => s.id === e.draft.compareId) && (
            <option value={e.draft.compareId}>Missing timeline</option>
          )}
        {options.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}
export function TimelineLibrary({
  editor: e,
  valid,
}: Readonly<{ editor: Controls; valid: boolean }>) {
  const id = useId();
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        <TimelineSelect editor={e} />
        <label htmlFor={id} className="grid min-w-0 gap-1 text-xs">
          <span>Timeline name</span>
          <Input
            id={id}
            maxLength={120}
            value={e.draft.name}
            onChange={(event) =>
              e.set({ ...e.draft, name: event.target.value })
            }
          />
        </label>
        <ComparisonSelect editor={e} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!valid || (!e.dirty && !!e.active)}
          onClick={() => void e.persist()}
        >
          Save timeline
        </Button>
        <Button variant="outline" onClick={e.copy}>
          Make a copy
        </Button>
        {e.active && (
          <Button variant="outline" onClick={() => void e.persist(true)}>
            Delete timeline
          </Button>
        )}
      </div>
      {e.addMissing && (
        <Button variant="outline" onClick={e.addMissing}>
          Add missing household members
        </Button>
      )}
      {e.draft.endDate !== e.endDate && (
        <Button
          variant="outline"
          onClick={() => e.set({ ...e.draft, endDate: e.endDate })}
        >
          Use forecast end date {e.endDate}
        </Button>
      )}
      {e.error !== "" && <p role="alert">{e.error}</p>}
      <output className="block" aria-label="Timeline status">
        {e.notice || (e.dirty ? "Unsaved timeline changes." : "")}
      </output>
    </div>
  );
}
