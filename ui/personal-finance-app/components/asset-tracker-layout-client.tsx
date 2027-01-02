"use client";

import type { ReactNode } from "react";
import { AssetTrackerProvider } from "./asset-tracker-provider";
import { AssetTrackerLoadingState } from "./asset-tracker-route-state";
import { AssetTrackerShell } from "./asset-tracker-shell";
import { FundSession, useDemoSession, useWorkspaceMode } from "./demo-session";

export function AssetTrackerLayoutClient({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <FundSession standalone>
      <Workspace>{children}</Workspace>
    </FundSession>
  );
}

function Workspace({ children }: Readonly<{ children: ReactNode }>) {
  const demo = useDemoSession();
  const mode = useWorkspaceMode();
  if (demo === undefined) return <AssetTrackerLoadingState />;
  return (
    <AssetTrackerProvider key={mode} mode={mode}>
      <AssetTrackerShell>{children}</AssetTrackerShell>
    </AssetTrackerProvider>
  );
}
