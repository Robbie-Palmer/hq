"use client";

import type { ReactNode } from "react";
import { AssetTrackerProvider } from "./asset-tracker-provider";
import { AssetTrackerShell } from "./asset-tracker-shell";
import { FundSession } from "./demo-session";

export function AssetTrackerLayoutClient({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <FundSession>
      <AssetTrackerProvider>
        <AssetTrackerShell>{children}</AssetTrackerShell>
      </AssetTrackerProvider>
    </FundSession>
  );
}
