"use client";

import { Button } from "@hq/ui/button";
import { useState } from "react";
import { createLocalAssetTrackerApi } from "../api/assettracker";
import { createAssetTrackerBackup } from "../domain";
import { AccountHistoryImportDrawer } from "./account-history-import-drawer";
import { downloadFile } from "./asset-tracker-provider";
import { BrokerImport } from "./broker-import";
import { DataControls } from "./data-controls";
import { useWorkspaceMode } from "./demo-session";
import { HmrcStaticImportDrawer } from "./hmrc-static-import-drawer";
import { IncomeHistoryImportDrawer } from "./income-history-import-drawer";
import { SalaryCalculationHistory } from "./salary-calculation-history";
import { SalaryHistoryManager } from "./salary-history-manager";
import { SpreadsheetImportDrawer } from "./spreadsheet-import-drawer";
import { VanguardStatement } from "./vanguard-statement";

function LegacyBackup() {
  const [message, setMessage] = useState("");
  async function download() {
    try {
      const { persisted, data } = await createLocalAssetTrackerApi(
        window.localStorage,
      ).load();
      if (!persisted)
        return setMessage("No earlier household was found in this browser.");
      downloadFile(
        "assettracker-browser-backup.json",
        JSON.stringify(createAssetTrackerBackup(data), null, 2),
        "application/json",
      );
      setMessage("Downloaded your earlier household. Nothing was uploaded.");
    } catch {
      setMessage(
        "Could not read your earlier household. Check browser storage and try again.",
      );
    }
  }
  return (
    <section className="space-y-2 text-sm">
      <h2 className="font-semibold">
        Used Asset Tracker before sign-in was available?
      </h2>
      <p>
        You can download the household saved in this browser without uploading
        it.
      </p>
      <Button variant="outline" onClick={download}>
        Download earlier browser data
      </Button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function ImportsRoute() {
  const mode = useWorkspaceMode();
  return (
    <div className="min-w-0 space-y-8 overflow-x-clip">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">Imports</h1>
        <p className="text-lg text-muted-foreground">
          Import account, income, and salary history or back up your household.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <SpreadsheetImportDrawer />
        <AccountHistoryImportDrawer />
        <IncomeHistoryImportDrawer />
        <HmrcStaticImportDrawer />
      </div>
      <VanguardStatement />
      <BrokerImport />
      <SalaryHistoryManager />
      <SalaryCalculationHistory />
      <DataControls mode="data" />
      {mode !== "local" && <LegacyBackup />}
    </div>
  );
}
