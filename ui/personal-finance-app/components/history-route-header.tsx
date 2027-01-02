import Link from "next/link";
import { AccountHistoryImportDrawer } from "./account-history-import-drawer";

export function HistoryRouteHeader() {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">
          Portfolio history
        </h1>
        <p className="text-muted-foreground">
          Track net worth, contributions and asset allocation. Visit{" "}
          <Link className="underline" href="/assettracker/income">
            Income
          </Link>{" "}
          for salary and take-home pay.
        </p>
      </div>
      <AccountHistoryImportDrawer />
    </div>
  );
}
