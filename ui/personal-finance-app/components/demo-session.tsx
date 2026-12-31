"use client";

import { Button } from "@hq/ui/button";
import type {
  PersonalCatalogue,
  PersonalDisclosure,
} from "personal-finance-contracts/fund-market";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";

// Fund tools have their own private endpoints outside the household API.
type DemoFunds = {
  catalogue: PersonalCatalogue;
  setCatalogue: (value: PersonalCatalogue) => void;
  disclosures: Map<string, PersonalDisclosure | null>;
};
export type WorkspaceMode = "local" | "demo" | "private";
const WorkspaceContext = createContext<WorkspaceMode>("local");
export function useWorkspaceMode() {
  return useContext(WorkspaceContext);
}
// null uses private endpoints, undefined waits for the session probe.
const DemoContext = createContext<DemoFunds | null | undefined>(null);
export function useDemoSession() {
  return useContext(DemoContext);
}

function useDemoFunds(): DemoFunds {
  const [catalogue, setCatalogue] = useState<PersonalCatalogue>({
    revision: 0,
    entries: [],
    allocations: [],
  });
  const [disclosures] = useState(
    () => new Map<string, PersonalDisclosure | null>(),
  );
  return { catalogue, setCatalogue, disclosures };
}

export function DemoSession({ children }: { children: ReactNode }) {
  const funds = useDemoFunds();
  return <DemoContext.Provider value={funds}>{children}</DemoContext.Provider>;
}

async function detectFundMode(signal: AbortSignal) {
  const response = await fetch("/api/finance/auth/get-session", {
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("Session probe failed");
  const session: unknown = await response.json();
  if (session === null) return "demo";
  if (
    typeof session !== "object" ||
    !("user" in session) ||
    !session.user ||
    !("session" in session) ||
    !session.session
  )
    throw new Error("Invalid session response");
  return "private";
}

export function FundSession({
  children,
  standalone = false,
}: {
  children: ReactNode;
  standalone?: boolean;
}) {
  const funds = useDemoFunds();
  const [mode, setMode] = useState<"checking" | WorkspaceMode | "error">(
    "checking",
  );
  useEffect(() => {
    const request = new AbortController();
    if (
      standalone &&
      ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)
    ) {
      setMode("local");
      return;
    }
    void detectFundMode(request.signal)
      .then((next) => {
        if (!request.signal.aborted) setMode(next);
      })
      .catch(() => {
        // A failed probe must not redirect a signed-in save into memory.
        if (!request.signal.aborted) setMode("error");
      });
    return () => request.abort();
  }, [standalone]);
  if (mode === "error")
    return (
      <main className="mx-auto max-w-lg space-y-4 p-6">
        <h1 className="text-xl font-semibold">Asset Tracker</h1>
        <p role="alert">
          We couldn’t check your sign-in status. Your saved household hasn’t
          been opened.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => window.location.reload()}>Try again</Button>
          <Button variant="outline" onClick={() => setMode("demo")}>
            Open demo
          </Button>
        </div>
      </main>
    );
  const value =
    mode === "checking" ? undefined : mode === "private" ? null : funds;
  return (
    <WorkspaceContext.Provider value={mode === "checking" ? "local" : mode}>
      <DemoContext.Provider value={value}>{children}</DemoContext.Provider>
    </WorkspaceContext.Provider>
  );
}
