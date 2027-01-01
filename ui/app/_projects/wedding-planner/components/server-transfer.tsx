"use client";

import { Button } from "@hq/ui/button";
import { QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { canonicalWeddingPlan } from "../application/queries";
import {
  checkServerPlan,
  copyToServer,
  PlanServiceError,
  signIn,
  signOut,
} from "../application/server-plan";
import { usePlanSession } from "./plan-session";
import type { WeddingPlanRouteState } from "./use-wedding-plan";
import { WorkflowFormSection } from "./workflow-patterns";

function confirmExit(plan: WeddingPlanRouteState) {
  return (
    !plan.error ||
    window.confirm(
      "Leave without saving? Export a backup first if you need these changes.",
    )
  );
}

function useServerTransfer(plan: WeddingPlanRouteState) {
  const session = usePlanSession();
  const [loginMessage, setLoginMessage] = useState("");
  // Scope private snapshots to this screen. Re-opening Exports requires a
  // fresh session check, including after sign-out in a different tab.
  const [client] = useState(() => new QueryClient());
  const remote = useQuery(
    {
      queryKey: ["wedding-plan"],
      queryFn: checkServerPlan,
      enabled: false,
      retry: false,
      gcTime: 0,
    },
    client,
  );
  const { refetch } = remote;
  useEffect(() => {
    if (!session || session.server) return;
    const url = new URL(window.location.href);
    const result = url.searchParams.get("signIn");
    if (!result) return;
    url.searchParams.delete("signIn");
    window.history.replaceState(window.history.state, "", url);
    // The redirect only prompts a fresh session check. Copying and opening
    // still require explicit confirmation after the server responds.
    if (result === "complete") void refetch();
    if (result === "denied")
      setLoginMessage(
        "Choose a verified Google account approved for this planner.",
      );
    if (result === "retry")
      setLoginMessage(
        "Google sign-in didn’t finish. Sign in again to continue.",
      );
  }, [session, refetch]);
  const action = useMutation(
    {
      mutationFn: async (choice: "copy" | "open" | "login" | "logout") => {
        if (choice === "login") return signIn();
        if (choice === "logout") {
          await signOut();
          client.removeQueries({ queryKey: ["wedding-plan"] });
          session?.open(null);
          return;
        }
        await plan.flush();
        if (choice === "copy" && remote.data?.plan === null && plan.state) {
          session?.open(
            await copyToServer(
              canonicalWeddingPlan(plan.state),
              remote.data.ownerEmail,
            ),
          );
        } else if (choice === "open" && remote.data?.plan) {
          const fresh = await checkServerPlan();
          if (!fresh.plan || fresh.id !== remote.data.id)
            throw new PlanServiceError(409);
          session?.open(fresh);
        }
      },
      retry: false,
      gcTime: 0,
    },
    client,
  );
  const busy = remote.isFetching || action.isPending || plan.saving;
  const error = action.error ?? remote.error;
  const canSignIn =
    !!loginMessage ||
    (error instanceof PlanServiceError && [401, 403].includes(error.status));
  function check() {
    setLoginMessage("");
    action.reset();
    void refetch();
  }
  return {
    session,
    remote,
    action,
    busy,
    error,
    canSignIn,
    check,
    loginMessage,
  };
}

export function ServerTransfer({
  plan,
}: Readonly<{ plan: WeddingPlanRouteState }>) {
  const transfer = useServerTransfer(plan);
  const { session, remote, action, busy, error } = transfer;
  if (!session || plan.loading) return null;
  return (
    <WorkflowFormSection
      title={session.server ? "Editing the server plan" : "Private server plan"}
      description={
        session.server
          ? "Changes save to the server. Your original browser copy is untouched. Return to the browser copy at any time."
          : "Sign in to open a saved plan or copy this browser’s plan, including private notes. Your browser copy stays here."
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        {!session.server && (
          <OpenPlan transfer={transfer} hasPlan={!!plan.state} />
        )}
        {session.server && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (confirmExit(plan)) session.open(null);
            }}
          >
            Return to browser copy
          </Button>
        )}
        {(session.server || remote.isSuccess) && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (confirmExit(plan)) action.mutate("logout");
            }}
          >
            Sign out
          </Button>
        )}
      </div>
      {(error || transfer.loginMessage) && (
        <p role="alert" className="editor-error">
          {error?.message ?? transfer.loginMessage}
        </p>
      )}
    </WorkflowFormSection>
  );
}

function OpenPlan({
  transfer,
  hasPlan,
}: Readonly<{
  transfer: ReturnType<typeof useServerTransfer>;
  hasPlan: boolean;
}>) {
  const { action, remote, busy, error, canSignIn, check } = transfer;
  return (
    <>
      <Button variant="outline" disabled={busy} onClick={check}>
        {remote.isFetching ? "Checking…" : "Check server"}
      </Button>
      {canSignIn && (
        <Button disabled={busy} onClick={() => action.mutate("login")}>
          Sign in with Google
        </Button>
      )}
      {!error &&
        remote.data?.plan === null &&
        (hasPlan ? (
          <Button
            className="h-auto max-w-full whitespace-normal wrap-anywhere"
            disabled={busy}
            onClick={() => action.mutate("copy")}
          >
            Copy to {remote.data.ownerEmail} and open
          </Button>
        ) : (
          <p>No server plan yet. Start a plan or import a backup first.</p>
        ))}
      {!error && remote.data?.plan && (
        <Button disabled={busy} onClick={() => action.mutate("open")}>
          Open server plan · {remote.data.plan.guests.length} guests
        </Button>
      )}
    </>
  );
}
