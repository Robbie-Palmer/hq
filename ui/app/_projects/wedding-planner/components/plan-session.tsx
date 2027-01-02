"use client";

import { Button } from "@hq/ui/button";
import { Heart } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  createPlannerApplication,
  type PlannerApplication,
} from "../application/application";
import {
  checkServerPlan,
  PlanServiceError,
  SharedPlanPendingError,
  serverRepository,
  signIn,
  signOut,
} from "../application/server-plan";
import { PlanContext, usePlanState } from "./use-wedding-plan";
import { WorkflowErrorState, WorkflowLoadingState } from "./workflow-patterns";

const LogoutContext = createContext<(() => void) | null>(null);

export function SignOutButton() {
  const logout = useContext(LogoutContext);
  const plan = useContext(PlanContext);
  if (!logout || !plan) return null;
  return (
    <Button
      variant="outline"
      disabled={plan.saving}
      onClick={() => {
        if (
          !plan.failedSave ||
          window.confirm("Discard unsaved changes and sign out?")
        )
          logout();
      }}
    >
      Sign out
    </Button>
  );
}

function ActivePlan({
  application,
  shared,
  children,
}: Readonly<{
  application: PlannerApplication;
  shared: boolean;
  children: ReactNode;
}>) {
  const plan = usePlanState(application);
  return (
    <PlanContext.Provider value={{ ...plan, shared }}>
      {children}
    </PlanContext.Provider>
  );
}

type Session =
  | { status: "loading" }
  | { status: "signed-out"; message?: string }
  | { status: "unavailable" }
  | { status: "pending" }
  | { status: "ready"; application: PlannerApplication; shared: boolean };

function consumeSignInResult() {
  const url = new URL(window.location.href);
  const result = url.searchParams.get("signIn");
  if (result) {
    url.searchParams.delete("signIn");
    window.history.replaceState(window.history.state, "", url);
  }
  return result;
}

function SignInPanel({ message }: Readonly<{ message?: string }>) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <section className="workflow-state wedding-sign-in">
      <span className="brand-mark">
        <Heart aria-hidden="true" size={18} />
      </span>
      <h1 className="text-2xl font-semibold">Wedding planner</h1>
      <p>Sign in with an approved Google account to open your private plan.</p>
      {message && <p role="alert">{message}</p>}
      {failed && <p role="alert">Could not start Google sign-in. Try again.</p>}
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await signIn();
          } catch {
            setFailed(true);
            setBusy(false);
          }
        }}
      >
        Sign in with Google
      </Button>
    </section>
  );
}

const channelName = "wedding-planner:sign-out";
const denied = "Choose a verified Google account approved for this planner.";

function sessionFailure(cause: unknown, result: string | null): Session {
  if (cause instanceof SharedPlanPendingError) return { status: "pending" };
  if (
    !(cause instanceof PlanServiceError) ||
    ![401, 403].includes(cause.status)
  )
    return { status: "unavailable" };
  if (result === "denied" || cause.status === 403)
    return { status: "signed-out", message: denied };
  if (result)
    return {
      status: "signed-out",
      message: "Google sign-in didn’t finish. Sign in again to continue.",
    };
  return { status: "signed-out" };
}

function useOwnerSession() {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const [logoutError, setLogoutError] = useState(false);
  useEffect(() => {
    let active = true;
    const channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel(channelName)
        : null;
    function lock() {
      active = false;
      setSession({ status: "signed-out" });
    }
    if (channel) channel.onmessage = lock;
    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);
    // The callback result is informational. Only the authenticated plan API
    // can authorize an editor, including the empty state for a new owner.
    checkServerPlan()
      .then((snapshot) => {
        if (!active) return;
        consumeSignInResult();
        setSession({
          status: "ready",
          shared: snapshot.shared,
          application: createPlannerApplication(
            serverRepository(snapshot, lock),
          ),
        });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setSession(sessionFailure(cause, consumeSignInResult()));
      });
    return () => {
      active = false;
      window.removeEventListener("pageshow", restore);
      channel?.close();
    };
  }, []);

  async function logout() {
    setLogoutError(false);
    try {
      await signOut();
    } catch {
      setLogoutError(true);
      return;
    }
    setSession({ status: "signed-out" });
    if (typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel(channelName);
      channel.postMessage("logout");
      channel.close();
    }
  }

  return { session, logout, logoutError };
}

export function PlanSession({ children }: Readonly<{ children: ReactNode }>) {
  const { session, logout, logoutError } = useOwnerSession();
  if (session.status === "ready")
    return (
      <LogoutContext.Provider value={logout}>
        {logoutError && <p role="alert">Could not sign out. Try again.</p>}
        <ActivePlan application={session.application} shared={session.shared}>
          {children}
        </ActivePlan>
      </LogoutContext.Provider>
    );
  return (
    <div className="editor-app">
      <main className="editor-main mx-auto max-w-xl">
        {session.status === "loading" && <WorkflowLoadingState />}
        {session.status === "signed-out" && (
          <SignInPanel message={session.message} />
        )}
        {session.status === "pending" && (
          <>
            <WorkflowErrorState
              message="Your partner needs to sign in once to set up the shared plan. Then try again."
              onRetry={() => window.location.reload()}
            />
            {logoutError && <p role="alert">Could not sign out. Try again.</p>}
            <Button variant="outline" onClick={logout}>
              Sign out
            </Button>
          </>
        )}
        {session.status === "unavailable" && (
          <WorkflowErrorState
            message="The wedding planner is unavailable. Try again to load your plan."
            onRetry={() => window.location.reload()}
          />
        )}
      </main>
    </div>
  );
}
