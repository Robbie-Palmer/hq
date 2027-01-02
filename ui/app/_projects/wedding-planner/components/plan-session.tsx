"use client";

import { Button } from "@hq/ui/button";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import type { PlanSnapshot } from "wedding-planner-contracts";
import {
  browserPlannerApplication,
  createPlannerApplication,
  type PlannerApplication,
} from "../application/application";
import {
  rememberServerPlan,
  resumeServerPlan,
  serverRepository,
} from "../application/server-plan";
import { PlanContext, usePlanState } from "./use-wedding-plan";
import { WorkflowErrorState, WorkflowLoadingState } from "./workflow-patterns";

type Session = {
  server: boolean;
  open(snapshot: PlanSnapshot | null): void;
};

const SessionContext = createContext<Session | null>(null);
export function usePlanSession() {
  return useContext(SessionContext);
}

function applicationFor(snapshot: PlanSnapshot | null) {
  return snapshot
    ? createPlannerApplication(serverRepository(snapshot))
    : browserPlannerApplication;
}

function ActivePlan({
  application,
  children,
}: Readonly<{ application: PlannerApplication; children: ReactNode }>) {
  const plan = usePlanState(application);
  return <PlanContext.Provider value={plan}>{children}</PlanContext.Provider>;
}

export function PlanSession({ children }: Readonly<{ children: ReactNode }>) {
  const [application, setApplication] = useState<PlannerApplication | null>(
    null,
  );
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let active = true;
    resumeServerPlan()
      .then((snapshot) => {
        if (active) setApplication(applicationFor(snapshot));
      })
      .catch((cause: Error) => {
        if (active) setFailure(cause.message);
      });
    return () => {
      active = false;
    };
  }, []);
  if (!application)
    return (
      <main className="editor-main">
        {failure ? (
          <>
            <WorkflowErrorState
              message={failure}
              onRetry={() => window.location.reload()}
            />
            <Button
              onClick={() => {
                rememberServerPlan(null);
                setApplication(browserPlannerApplication);
              }}
            >
              Return to browser copy
            </Button>
          </>
        ) : (
          <WorkflowLoadingState />
        )}
      </main>
    );
  const server = application !== browserPlannerApplication;
  function open(snapshot: PlanSnapshot | null) {
    rememberServerPlan(snapshot?.id ?? null);
    setApplication(applicationFor(snapshot));
  }
  return (
    <SessionContext.Provider value={{ server, open }}>
      <ActivePlan key={server ? "server" : "browser"} application={application}>
        {children}
      </ActivePlan>
    </SessionContext.Provider>
  );
}
