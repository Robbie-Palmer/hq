"use client";

import type { ReactNode } from "react";
import { AssetTrackerProvider } from "./asset-tracker-provider";
import { AssetTrackerShell } from "./asset-tracker-shell";
import { DemoSession } from "./demo-session";

export function AssetTrackerLayoutClient({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <DemoSession>
      <AssetTrackerProvider>
        <AssetTrackerShell>{children}</AssetTrackerShell>
      </AssetTrackerProvider>
    </DemoSession>
  );
}
