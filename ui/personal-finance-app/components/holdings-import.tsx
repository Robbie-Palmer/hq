"use client";
import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  type CatalogueEntry,
  PersonalDisclosure,
} from "personal-finance-contracts/fund-market";
import { useEffect, useRef, useState } from "react";
import type { parseVanguardHoldings } from "../domain/vanguardHoldings";
import { holdingsHeader } from "../domain/vanguardHoldings";
import { useDemoSession } from "./demo-session";

type Preview = ReturnType<typeof parseVanguardHoldings>;

function summary({ date, holdings }: PersonalDisclosure) {
  const covered = holdings.reduce((sum, h) => sum + h.weight, 0);
  return `${date} · ${holdings.length.toLocaleString("en-GB")} weighted positions · ${(covered * 100).toFixed(2)}% covered`;
}

type ImportProps = {
  fund: CatalogueEntry;
  hidden: boolean;
  saved?: PersonalDisclosure | null;
  providerDate?: string | null;
  onSave: (isin: string, value: PersonalDisclosure | null) => void;
};
function disclosureRevision(
  value: unknown,
  snapshot: PersonalDisclosure | null,
) {
  if (snapshot === null && value === null) return null;
  if (typeof value === "string" && value.length === 64) return value;
  throw new Error("Invalid holdings revision");
}

function useDisclosure({ fund, saved, onSave }: ImportProps) {
  const demo = useDemoSession();
  const disclosures = demo?.disclosures;
  const url = `/api/finance/v1/funds/${fund.isin}/personal-disclosure`;
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  const reader = useRef<Worker | null>(null);
  useEffect(() => {
    const request = new AbortController();
    if (attempt > 0) setMessage("Checking saved holdings…");
    async function load() {
      try {
        const response = await fetch(url, {
          credentials: "same-origin",
          signal: request.signal,
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        const snapshot = PersonalDisclosure.nullable().parse(data.snapshot);
        if (!request.signal.aborted) {
          setRevision(disclosureRevision(data.revision, snapshot));
          onSave(fund.isin, snapshot);
          setMessage("");
        }
      } catch {
        if (!request.signal.aborted)
          setMessage("Could not check your saved holdings.");
      }
    }
    if (demo === undefined) return () => request.abort();
    if (disclosures) onSave(fund.isin, disclosures.get(fund.isin) ?? null);
    else void load();
    return () => {
      request.abort();
      reader.current?.terminate();
    };
  }, [onSave, attempt, fund.isin, url, demo, disclosures]);

  function read(file: File) {
    setPreview(undefined);
    if (file.size > 12 * 1024 * 1024 || !/\.(xlsx|csv)$/i.test(file.name)) {
      setMessage("Choose an XLSX or CSV up to 12 MB.");
      return;
    }
    setBusy(true);
    setMessage("Checking the fund, date and weights…");
    function finish(error: string) {
      reader.current?.terminate();
      setBusy(false);
      setMessage(error);
    }
    try {
      const worker = new Worker(
        new URL("../workers/holdings.worker.ts", import.meta.url),
        { type: "module" },
      );
      reader.current = worker;
      worker.onerror = () => finish("Could not open the holdings spreadsheet.");
      worker.onmessage = ({
        data,
      }: MessageEvent<Preview | { error: string }>) => {
        if ("error" in data) return finish(data.error);
        if (saved && data.snapshot.date < saved.date)
          return finish("This file is older than your saved holdings.");
        setPreview(data);
        finish("");
      };
      worker.postMessage({ file, fund });
    } catch {
      finish("Could not start the spreadsheet reader.");
    }
  }

  async function replace(snapshot: PersonalDisclosure | null) {
    if (disclosures) {
      disclosures.set(fund.isin, snapshot);
      setPreview(undefined);
      onSave(fund.isin, snapshot);
      setMessage("Updated for this browser session.");
      return;
    }
    setBusy(true);
    setMessage("Saving…");
    try {
      const response = await fetch(url, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: revision, snapshot }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.saved !== true) throw new Error();
      setRevision(disclosureRevision(result.revision, snapshot));
      setPreview(undefined);
      onSave(fund.isin, snapshot);
      setMessage(
        snapshot
          ? "Holdings saved to your profile."
          : "Private holdings removed.",
      );
    } catch {
      setRevision(undefined);
      setPreview(undefined);
      setMessage(
        "Could not confirm the change. Reload and review the saved holdings.",
      );
    } finally {
      setBusy(false);
    }
  }
  const needsReload = !disclosures && revision === undefined;
  return {
    busy: busy || needsReload,
    needsReload,
    message,
    preview,
    read,
    replace,
    retry: () => {
      setMessage("");
      setAttempt(attempt + 1);
    },
  };
}
type Actions = ReturnType<typeof useDisclosure>;
function DisclosureActions({
  saved,
  actions,
}: {
  saved: ImportProps["saved"];
  actions: Actions;
}) {
  const { preview, busy, replace } = actions;
  return (
    <>
      {" "}
      {preview && (
        <div className="my-2 space-y-2">
          <p>
            {summary(preview.snapshot)} · {preview.rounded} entries rounded to
            zero. Unreported weight stays unknown.
          </p>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void replace(preview.snapshot)}
          >
            {saved ? "Replace holdings" : "Save holdings"}
          </Button>
        </div>
      )}
      {saved && !preview && (
        <Button
          size="sm"
          className="mt-2"
          variant="outline"
          disabled={busy}
          onClick={() => void replace(null)}
        >
          Remove my saved holdings
        </Button>
      )}
    </>
  );
}
function DisclosureFile({
  fund,
  saved,
  actions,
}: {
  fund: CatalogueEntry;
  saved: ImportProps["saved"];
  actions: Actions;
}) {
  const { busy, read } = actions;
  return (
    <>
      {" "}
      <p className="my-2">
        Choose the Vanguard Holdings details spreadsheet for {fund.name} or a
        CSV for {fund.isin}. Only the dated weights, companies, sectors and
        regions are used for the breakdown. Download a new file to update them.
      </p>
      <a
        className="underline"
        download="fund-holdings.csv"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(`${holdingsHeader}\n${fund.isin},,,,,`)}`}
      >
        Download holdings CSV template
      </a>
      <p>One ISIN and date (YYYY-MM-DD) per file. Use 2.5 for a 2.5% weight.</p>
      <Input
        aria-label="Fund holdings spreadsheet"
        type="file"
        accept=".xlsx,.csv"
        disabled={busy || saved === undefined}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) read(file);
        }}
      />
    </>
  );
}
export function HoldingsImport(props: ImportProps) {
  const { fund, hidden, saved, providerDate } = props;
  const actions = useDisclosure(props);
  const { message } = actions;
  if (hidden)
    return saved === undefined && message ? (
      <p role="status">
        {fund.name} · {message}
      </p>
    ) : null;
  return (
    <div className="space-y-2 border-t pt-2 text-xs">
      {saved && (
        <p>
          <strong>Your holdings</strong> · {summary(saved)}. Used in place of
          the provider breakdown until you replace or remove it.
        </p>
      )}
      {saved && providerDate && providerDate > saved.date && (
        <p>
          Newer provider data is available for {providerDate}. Import a newer
          Vanguard file to refresh the full breakdown.
        </p>
      )}
      <details>
        <summary className="cursor-pointer font-medium">
          Import holdings (Vanguard XLSX or CSV)
        </summary>
        <DisclosureFile fund={fund} saved={saved} actions={actions} />
        <DisclosureActions saved={saved} actions={actions} />
        {message && actions.needsReload && (
          <Button size="sm" onClick={actions.retry}>
            Reload holdings
          </Button>
        )}
      </details>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
