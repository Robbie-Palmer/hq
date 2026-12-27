"use client";

import type {
  PersonalCatalogue,
  PersonalDisclosure,
} from "personal-finance-contracts/fund-market";
import { createContext, type ReactNode, useContext, useState } from "react";

// Fund tools have their own private endpoints outside the household API.
type DemoFunds = {
  catalogue: PersonalCatalogue;
  setCatalogue: (value: PersonalCatalogue) => void;
  disclosures: Map<string, PersonalDisclosure | null>;
};
const DemoContext = createContext<DemoFunds | null>(null);
export function useDemoSession() {
  return useContext(DemoContext);
}
export function DemoSession({ children }: { children: ReactNode }) {
  const [catalogue, setCatalogue] = useState<PersonalCatalogue>({
    revision: 0,
    entries: [],
    allocations: [],
  });
  const [disclosures] = useState(
    () => new Map<string, PersonalDisclosure | null>(),
  );
  return (
    <DemoContext.Provider value={{ catalogue, setCatalogue, disclosures }}>
      {children}
    </DemoContext.Provider>
  );
}
