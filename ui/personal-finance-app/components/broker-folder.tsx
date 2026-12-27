"use client";
import { Button } from "@hq/ui/button";
import type { BrokerEntry } from "finance-tax-rules/share-ledger";
import { useEffect, useRef, useState } from "react";
import { brokerFile, mergeEntries } from "../domain/brokerImport";

type Folder = { name: string; values(): AsyncIterable<FileSystemHandle> };
type Picker = Window & { showDirectoryPicker?: () => Promise<Folder> };

async function readFolder(dir: Folder, isin: string, previous: string) {
  const files: File[] = [];
  for await (const item of dir.values()) {
    if (
      item.kind !== "file" ||
      !/\.(csv|tsv|xlsx)$/i.test(item.name) ||
      item.name.startsWith("~$")
    )
      continue;
    files.push(await (item as FileSystemFileHandle).getFile());
  }
  if (files.reduce((n, f) => n + f.size, 0) > 20_000_000)
    throw new Error("Limit this folder to 20 MB of statements.");
  files.sort((a, b) => a.name.localeCompare(b.name));
  const signature = JSON.stringify(
    files.map((f) => JSON.stringify([f.name, f.size, f.lastModified])),
  );
  if (signature === previous) return;
  let rows: BrokerEntry[] = [];
  for (const f of files) rows = mergeEntries(rows, await brokerFile(f, isin));
  return { signature, rows, count: files.length };
}

// Read only direct children of a folder explicitly chosen for this account.
// No handle survives navigation. Each batch still requires review and save.
export function BrokerFolder({
  isin,
  stage,
}: {
  isin: string;
  stage: (entries: BrokerEntry[]) => void;
}) {
  const [folder, select] = useState<Folder>();
  const [status, report] = useState("");
  const receive = useRef(stage);
  useEffect(() => {
    receive.current = stage;
  }, [stage]);
  useEffect(() => {
    if (!folder) return;
    let stopped = false,
      previous = "";
    let timer: ReturnType<typeof setTimeout>;
    function reportFailure(error: unknown) {
      if (!stopped) report(String(error));
    }
    async function scan(dir: Folder) {
      try {
        const result = await readFolder(dir, isin, previous);
        if (!stopped && result) {
          receive.current(result.rows);
          previous = result.signature;
          report(
            `${result.count} files checked. Changes are staged for review only.`,
          );
        }
      } catch (error) {
        reportFailure(error);
      }
      if (!stopped) timer = setTimeout(() => void scan(dir), 60000);
    }
    void scan(folder);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [folder, isin]);
  const [available, ready] = useState(false);
  useEffect(() => ready(!!(window as Picker).showDirectoryPicker), []);
  if (!available) return null;
  return (
    <div className="space-y-1">
      <Button
        variant="outline"
        size="sm"
        onClick={async () => {
          report("");
          if (folder) {
            select(undefined);
            return;
          }
          try {
            select(await (window as Picker).showDirectoryPicker?.());
          } catch (e) {
            if (!(e instanceof DOMException && e.name === "AbortError"))
              report(String(e));
          }
        }}
      >
        {folder ? "Stop checking folder" : "Watch a broker folder"}
      </Button>
      <p className="text-xs">
        {folder
          ? `Checking ${folder.name} every minute while Imports is open.`
          : "Select a dedicated folder of CSV, TSV or XLSX files for this account and ISIN only."}{" "}
        {status}
      </p>
    </div>
  );
}
