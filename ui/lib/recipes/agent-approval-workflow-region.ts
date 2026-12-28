import type {
  ApprovalAction,
  ApprovalIntent,
  ApprovalSession,
} from "@/lib/recipes/agent-approval-machine-contract";
import type { AgentApprovalStateConfig } from "@/lib/recipes/agent-approval-machine-setup";
import { reauthenticationState } from "@/lib/recipes/agent-approval-reauthentication-state";

export const workflowRegion = {
  initial: "routing",
  states: {
    routing: {
      always: [
        {
          guard: "canResume",
          target: "deciding",
          actions: "prepareResume",
        },
        {
          guard: "resumeIdentityChanged",
          target: "reauthenticating",
          actions: "prepareIdentityMismatch",
        },
        {
          guard: "hasReauthentication",
          target: "reauthenticating",
        },
        { target: "review" },
      ],
    },
    review: {
      on: {
        APPROVE: {
          guard: "hasAgent",
          target: "deciding",
          actions: "selectDecision",
        },
        DENY: {
          target: "deciding",
          actions: "selectDecision",
        },
      },
    },
    deciding: {
      invoke: {
        id: "decideApproval",
        src: "decideApproval",
        input: ({ context }) => ({
          action: context.action as ApprovalAction,
          intent: context.intent as ApprovalIntent,
        }),
        onDone: [
          {
            guard: "selectedApprove",
            target: "#agentApproval.approved",
          },
          { target: "#agentApproval.denied" },
        ],
        onError: [
          {
            guard: "canReauthenticate",
            target: "loadingProviders",
            actions: "clearError",
          },
          { target: "review", actions: "storeDecisionError" },
        ],
      },
    },
    loadingProviders: {
      on: {
        CANCEL_REAUTHENTICATION: {
          target: "review",
          actions: "cancelReauthentication",
        },
      },
      invoke: {
        id: "loadProviders",
        src: "loadProviders",
        input: ({ context }) => ({
          action: context.action as ApprovalAction,
          userId: (context.session as ApprovalSession).userId,
        }),
        onDone: [
          {
            guard: "hasProviders",
            target: "reauthenticating",
            actions: "storeProviders",
          },
          { target: "review", actions: "storeNoProvidersError" },
        ],
        onError: {
          target: "review",
          actions: "storeProviderLoadError",
        },
      },
    },
    reauthenticating: reauthenticationState,
  },
} satisfies AgentApprovalStateConfig;
