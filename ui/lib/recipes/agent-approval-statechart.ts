import type { ApprovalIntent } from "@/lib/recipes/agent-approval-machine-contract";
import {
  type AgentApprovalStateConfig,
  agentApprovalSetup,
} from "@/lib/recipes/agent-approval-machine-setup";
import { requestRegion } from "@/lib/recipes/agent-approval-request-region";
import { workflowRegion } from "@/lib/recipes/agent-approval-workflow-region";

const activeState = {
  type: "parallel",
  on: {
    SESSION_CHANGED: [
      {
        guard: "sessionEventIsSignedOut",
        target: "signedOut",
        actions: "storeSession",
      },
      { actions: "storeSession" },
    ],
  },
  states: {
    request: requestRegion,
    workflow: workflowRegion,
  },
} satisfies AgentApprovalStateConfig;

export const agentApprovalMachine = agentApprovalSetup.createMachine({
  id: "agentApproval",
  initial: "bootstrapping",
  context: ({ input }) => ({
    action: null,
    agent: null,
    error: null,
    host: null,
    intent: null,
    pendingProvider: null,
    reauthentication: null,
    resumeAction: null,
    session: input.session,
    sessionPending: input.sessionPending,
  }),
  on: {
    CANCEL: { target: "#agentApproval.cancelled" },
  },
  states: {
    bootstrapping: {
      invoke: {
        id: "readPageState",
        src: "readPageState",
        onDone: { target: "routing", actions: "storePageState" },
        onError: {
          target: "missingIntent",
          actions: "storeRequestError",
        },
      },
    },
    routing: {
      always: [
        { guard: "hasNoIntent", target: "missingIntent" },
        { guard: "sessionIsPending", target: "waitingForSession" },
        { guard: "hasNoSession", target: "signedOut" },
        { target: "loadingAgent" },
      ],
    },
    waitingForSession: {
      on: {
        SESSION_CHANGED: [
          {
            guard: "sessionEventIsPending",
            actions: "storeSession",
          },
          {
            guard: "sessionEventIsSignedOut",
            target: "signedOut",
            actions: "storeSession",
          },
          {
            guard: "sessionEventIsSignedIn",
            target: "loadingAgent",
            actions: "storeSession",
          },
        ],
      },
    },
    signedOut: {
      on: {
        SESSION_CHANGED: {
          guard: "sessionEventIsSignedIn",
          target: "loadingAgent",
          actions: "storeSession",
        },
      },
    },
    missingIntent: {},
    loadingAgent: {
      on: {
        SESSION_CHANGED: [
          {
            guard: "sessionEventIsSignedOut",
            target: "signedOut",
            actions: "storeSession",
          },
          { actions: "storeSession" },
        ],
      },
      invoke: {
        id: "loadAgent",
        src: "loadAgent",
        input: ({ context }) => ({ intent: context.intent as ApprovalIntent }),
        onDone: { target: "active", actions: "storeAgent" },
        onError: { target: "active", actions: "storeRequestError" },
      },
    },
    active: activeState,
    approved: { type: "final" },
    denied: { type: "final" },
    cancelled: { type: "final" },
  },
});
