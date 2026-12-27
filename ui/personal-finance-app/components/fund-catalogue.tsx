"use client";
import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  type CatalogueEntry,
  PersonalCatalogue,
} from "personal-finance-contracts/fund-market";
import { useEffect, useState } from "react";
import {
  catalogueHeader,
  defaultFund,
  importCatalogue,
} from "../domain/fundCatalogue";
import { useDemoSession } from "./demo-session";

const path = "/api/finance/v1/fund-catalogue";
const empty: PersonalCatalogue = { revision: 0, entries: [], allocations: [] };
export function useCatalogue() {
  const demo = useDemoSession();
  const [privateData, setData] = useState<PersonalCatalogue>();
  const data = demo?.catalogue ?? privateData;
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (demo !== null) return;
    const controller = new AbortController();
    if (attempt > 0) setMessage("Loading catalogue…");
    async function load() {
      try {
        const response = await fetch(path, {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const saved = PersonalCatalogue.parse(await response.json());
        if (!controller.signal.aborted) {
          setData(saved);
          setMessage("");
        }
      } catch {
        if (!controller.signal.aborted)
          setMessage(
            "Could not load your private catalogue. Some fund allocations may be missing.",
          );
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, demo]);
  async function save(next: PersonalCatalogue) {
    if (!data || busy) return false;
    const checked = PersonalCatalogue.safeParse(next);
    if (!checked.success) {
      setMessage(checked.error.issues[0]?.message ?? "Check your allocations.");
      return false;
    }
    if (demo) {
      demo.setCatalogue({ ...checked.data, revision: data.revision + 1 });
      setMessage("Updated for this browser session.");
      return true;
    }
    setBusy(true);
    setMessage("Saving…");
    try {
      const response = await fetch(path, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(checked.data),
      });
      if (
        !response.ok ||
        (await response.json()).revision !== data.revision + 1
      )
        throw new Error();
      setData({ ...checked.data, revision: data.revision + 1 });
      setMessage("Saved to your private catalogue.");
      return true;
    } catch {
      setMessage("Could not confirm the save. Reload to check for changes.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return {
    data: data ?? empty,
    ready: !!data && !busy,
    save,
    message,
    reload: () => retry(attempt + 1),
  };
}
export type CatalogueState = ReturnType<typeof useCatalogue>;
export const fundSelect =
  "w-full min-w-0 rounded-md border bg-background p-2 text-sm";
type PickerProps = {
  entries: Map<string, CatalogueEntry>;
  selected: CatalogueEntry;
  choose: (isin: string) => void;
};
function CatalogueResults({
  matches,
  choose,
}: {
  matches: CatalogueEntry[];
  choose: (id: string) => void;
}) {
  return (
    <div className="divide-y rounded-md border text-xs">
      {!matches.length && (
        <p className="p-2">
          No matching funds. Import another share class below.
        </p>
      )}
      {matches.slice(0, 5).map((f) => (
        <button
          key={f.isin}
          type="button"
          className="flex w-full flex-wrap justify-between gap-1 p-2 text-left hover:bg-muted"
          onClick={() => {
            choose(f.isin);
          }}
        >
          {f.name}
          <span className="text-muted-foreground">{f.isin}</span>
        </button>
      ))}
    </div>
  );
}
function CatalogueUpload({ state }: { state: CatalogueState }) {
  const [preview, setPreview] = useState<ReturnType<typeof importCatalogue>>();
  const [error, setError] = useState("");
  return (
    <details className="space-y-2 text-xs">
      <summary className="cursor-pointer font-medium">
        Import fund catalogue
      </summary>
      <p>
        Import a private index or add a single row for a workplace fund. Only
        the ISIN and search label are required. Older dated entries are skipped.
        Missing funds stay in your list.
      </p>
      <a
        className="underline"
        download="fund-catalogue.csv"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(`${catalogueHeader}\n${defaultFund.isin},${defaultFund.name},Equity,accumulation,unspecified,,,,`)}`}
      >
        Download catalogue template
      </a>
      <Input
        aria-label="Fund catalogue CSV"
        type="file"
        accept=".csv"
        disabled={!state.ready}
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          setPreview(undefined);
          setError("");
          try {
            if (file.size > 2 * 1024 * 1024)
              throw new Error("Choose a CSV up to 2 MB.");
            setPreview(importCatalogue(await file.text(), state.data.entries));
          } catch (e) {
            setError(e instanceof Error ? e.message : "Check the file.");
          }
        }}
      />
      {error && <p role="alert">{error}</p>}
      {preview && (
        <CatalogueConfirm
          preview={preview}
          state={state}
          clear={() => setPreview(undefined)}
        />
      )}
    </details>
  );
}
function CatalogueConfirm({
  preview,
  state,
  clear,
}: {
  preview: ReturnType<typeof importCatalogue>;
  state: CatalogueState;
  clear: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p>
        {preview.accepted} to import · {preview.skipped} older rows skipped
      </p>
      <Button
        size="sm"
        disabled={!state.ready || !preview.accepted}
        onClick={async () => {
          if (await state.save({ ...state.data, entries: preview.entries }))
            clear();
        }}
      >
        Save catalogue
      </Button>
      <Button size="sm" variant="outline" onClick={() => clear()}>
        Cancel
      </Button>
    </div>
  );
}
export function CataloguePicker({
  state,
  entries,
  selected,
  choose,
}: PickerProps & { state: CatalogueState }) {
  const [query, setQuery] = useState("");
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = [...entries.values()].filter((f) =>
    terms.every((t) =>
      [f.name, f.isin, f.category, f.policy].some((v) =>
        v.toLowerCase().includes(t),
      ),
    ),
  );
  return (
    <div className="min-w-0 space-y-2">
      <CatalogueControls
        entries={entries}
        selected={selected}
        choose={choose}
        query={query}
        setQuery={setQuery}
        matches={matches}
      />
      {query && (
        <CatalogueResults
          matches={matches}
          choose={(id) => {
            choose(id);
            setQuery("");
          }}
        />
      )}
      <FundMetadata selected={selected} />
      <CatalogueUpload state={state} key={state.data.revision} />
      <CatalogueStatus state={state} />
    </div>
  );
}

function CatalogueControls({
  entries,
  selected,
  choose,
  query,
  setQuery,
  matches,
}: PickerProps & {
  query: string;
  setQuery: (value: string) => void;
  matches: CatalogueEntry[];
}) {
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-[2fr_3fr]">
      <Input
        type="search"
        aria-label="Search fund catalogue"
        placeholder={`Search ${entries.size} by name or ISIN`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <select
        aria-label="Selected share class"
        className={fundSelect}
        value={selected.isin}
        onChange={(event) => {
          choose(event.target.value);
          setQuery("");
        }}
      >
        {!matches.includes(selected) && (
          <option value={selected.isin}>
            Choose a result ({matches.length})
          </option>
        )}
        {matches.map((fund) => (
          <option key={fund.isin} value={fund.isin}>
            {fund.name} · {fund.isin}
          </option>
        ))}
      </select>
    </div>
  );
}
function FundMetadata({ selected }: { selected: CatalogueEntry }) {
  return (
    <p className="text-xs text-muted-foreground">
      <strong className="text-foreground">{selected.name}</strong> ·{" "}
      {selected.isin} · {selected.category}
      {selected.costBps !== null &&
        ` · ${(selected.costBps / 100).toFixed(2)}% ongoing fund cost${selected.costDate ? ` at ${selected.costDate}` : ""}`}
      {selected.hedging === "explicit" && " · Hedged share class"}
    </p>
  );
}
function CatalogueStatus({ state }: { state: CatalogueState }) {
  return (
    <div>
      {state.message && (
        <p role="status" className="text-xs">
          {state.message}{" "}
          {!state.ready && state.message.startsWith("Could not load") && (
            <button type="button" className="underline" onClick={state.reload}>
              Retry
            </button>
          )}
        </p>
      )}
    </div>
  );
}
