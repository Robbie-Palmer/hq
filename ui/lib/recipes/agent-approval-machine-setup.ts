import { assign, fromPromise, setup } from "xstate";
import type { AgentDetail, AgentHost } from "@/lib/api/agents";
import {
  type AgentApprovalContext,
  type AgentApprovalEvent,
  type AgentApprovalInput,
  type ApprovalAction,
  type ApprovalIntent,
  type ApprovalPageState,
  type ApprovalProvider,
  type OAuthResult,
  type PendingReauthentication,
  ReauthenticationRequiredError,
} from "@/lib/recipes/agent-approval-machine-contract";

const missingActor = (name: string) =>
  Promise.reject(new Error(`Missing agent approval actor: ${name}`));

function actorOutput(event: AgentApprovalEvent): unknown {
  return "output" in event ? event.output : undefined;
}

function actorError(event: AgentApprovalEvent): unknown {
  return "error" in event ? event.error : undefined;
}

export const agentApprovalSetup = setup({
  types: {
    context: {} as AgentApprovalContext,
    events: {} as AgentApprovalEvent,
    input: {} as AgentApprovalInput,
  },
  actors: {
    readPageState: fromPromise<ApprovalPageState>(() =>
      missingActor("readPageState"),
    ),
    loadAgent: fromPromise<AgentDetail, { intent: ApprovalIntent }>(() =>
      missingActor("loadAgent"),
    ),
    loadHost: fromPromise<AgentHost, { hostId: string }>(() =>
      missingActor("loadHost"),
    ),
    decideApproval: fromPromise<
      void,
      { action: ApprovalAction; intent: ApprovalIntent }
    >(() => missingActor("decideApproval")),
    loadProviders: fromPromise<
      ApprovalProvider[],
      { action: ApprovalAction; userId: string }
    >(() => missingActor("loadProviders")),
    startOAuth: fromPromise<
      OAuthResult,
      {
        intent: ApprovalIntent;
        pending: PendingReauthentication;
      }
    >(() => missingActor("startOAuth")),
  },
  guards: {
    hasNoIntent: ({ context }) => context.intent === null,
    sessionIsPending: ({ context }) => context.sessionPending,
    hasNoSession: ({ context }) => context.session === null,
    sessionEventIsPending: ({ event }) =>
      event.type === "SESSION_CHANGED" && event.pending,
    sessionEventIsSignedOut: ({ event }) =>
      event.type === "SESSION_CHANGED" && !event.pending && !event.session,
    sessionEventIsSignedIn: ({ event }) =>
      event.type === "SESSION_CHANGED" && Boolean(event.session),
    hasAgent: ({ context }) => context.agent !== null,
    canResume: ({ context }) =>
      Boolean(
        context.agent &&
          context.resumeAction &&
          context.session?.userId === context.resumeAction.userId,
      ),
    resumeIdentityChanged: ({ context }) =>
      Boolean(
        context.agent &&
          context.resumeAction &&
          context.session?.userId !== context.resumeAction.userId,
      ),
    hasReauthentication: ({ context }) => context.reauthentication !== null,
    canReauthenticate: ({ context, event }) =>
      context.session !== null &&
      event.type.startsWith("xstate.error.actor.") &&
      actorError(event) instanceof ReauthenticationRequiredError,
    hasProviders: ({ event }) => {
      const output = actorOutput(event);
      return (
        event.type.startsWith("xstate.done.actor.") &&
        Array.isArray(output) &&
        output.length > 0
      );
    },
    selectedApprove: ({ context }) => context.action === "approve",
    providerIsAvailable: ({ context, event }) =>
      event.type === "SELECT_PROVIDER" &&
      Boolean(context.reauthentication?.providers.includes(event.provider)),
  },
  actions: {
    storePageState: assign(({ event }) => {
      if (!event.type.startsWith("xstate.done.actor.")) return {};
      const page = actorOutput(event) as ApprovalPageState;
      return {
        error: page.error,
        intent: page.intent,
        reauthentication:
          page.reauthentication && !page.resume
            ? {
                action: page.reauthentication.action,
                providers: [page.reauthentication.provider],
                userId: page.reauthentication.userId,
              }
            : null,
        resumeAction:
          page.reauthentication && page.resume ? page.reauthentication : null,
      };
    }),
    storeSession: assign(({ event }) =>
      event.type === "SESSION_CHANGED"
        ? { session: event.session, sessionPending: event.pending }
        : {},
    ),
    storeAgent: assign(({ event }) =>
      event.type.startsWith("xstate.done.actor.")
        ? { agent: actorOutput(event) as AgentDetail }
        : {},
    ),
    storeHost: assign(({ event }) =>
      event.type.startsWith("xstate.done.actor.")
        ? { host: actorOutput(event) as AgentHost }
        : {},
    ),
    storeRequestError: assign(({ event }) => {
      const error = actorError(event);
      return {
        error:
          event.type.startsWith("xstate.error.actor.") && error instanceof Error
            ? error.message
            : "The agent request could not be loaded.",
      };
    }),
    selectDecision: assign(({ event }) => ({
      action: event.type === "APPROVE" ? "approve" : "deny",
      error: null,
    })),
    prepareResume: assign(({ context }) => ({
      action: context.resumeAction?.action ?? null,
      error: null,
      resumeAction: null,
    })),
    prepareIdentityMismatch: assign(({ context }) => ({
      error: "Use the same account that started this approval request.",
      reauthentication: context.resumeAction
        ? {
            action: context.resumeAction.action,
            providers: [context.resumeAction.provider],
            userId: context.resumeAction.userId,
          }
        : null,
      resumeAction: null,
    })),
    storeDecisionError: assign(({ event }) => {
      const error = actorError(event);
      return {
        action: null,
        error:
          event.type.startsWith("xstate.error.actor.") && error instanceof Error
            ? error.message
            : "The approval decision could not be saved.",
      };
    }),
    clearError: assign({ error: null }),
    storeProviders: assign(({ context, event }) => ({
      reauthentication:
        context.action &&
        context.session &&
        event.type.startsWith("xstate.done.actor.")
          ? {
              action: context.action,
              providers: actorOutput(event) as ApprovalProvider[],
              userId: context.session.userId,
            }
          : null,
    })),
    storeProviderLoadError: assign({
      action: null,
      error: "Your sign-in methods could not be loaded. Try again.",
      reauthentication: null,
    }),
    storeNoProvidersError: assign({
      action: null,
      error: "No linked sign-in method can confirm your identity.",
      reauthentication: null,
    }),
    selectProvider: assign(({ event }) => ({
      error: null,
      pendingProvider: event.type === "SELECT_PROVIDER" ? event.provider : null,
    })),
    storeOAuthResult: assign(({ event }) => ({
      error:
        event.type.startsWith("xstate.done.actor.") && actorOutput(event)
          ? (actorOutput(event) as OAuthResult).error
          : null,
      pendingProvider: null,
    })),
    storeOAuthError: assign({
      error: "Identity confirmation could not start. Try again.",
      pendingProvider: null,
    }),
    cancelReauthentication: assign({
      action: null,
      pendingProvider: null,
      reauthentication: null,
    }),
  },
});

type AgentApprovalMachineConfig = Parameters<
  typeof agentApprovalSetup.createMachine
>[0];

export type AgentApprovalStateConfig = NonNullable<
  AgentApprovalMachineConfig["states"]
>[string];
