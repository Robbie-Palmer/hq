"use client";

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
// null uses private endpoints; undefined waits for the session probe.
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
    signal,
  });
  // The standalone export has no API routes; every other failed probe stays
  // private-safe so an authenticated save cannot be redirected into memory.
  if (response.status === 404) return "demo" as const;
  if (!response.ok) throw new Error("Session probe failed");
  const session: unknown = await response.json();
  return session === null ? ("demo" as const) : ("private" as const);
}

export function FundSession({ children }: { children: ReactNode }) {
  const funds = useDemoFunds();
  const [mode, setMode] = useState<"checking" | "demo" | "private">("checking");
  useEffect(() => {
    const request = new AbortController();
    void detectFundMode(request.signal)
      .then((next) => {
        if (!request.signal.aborted) setMode(next);
      })
      .catch(() => {
        // A failed probe must not redirect a signed-in save into memory.
        if (!request.signal.aborted) setMode("private");
      });
    return () => request.abort();
  }, []);
  const value =
    mode === "checking" ? undefined : mode === "demo" ? funds : null;
  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}
