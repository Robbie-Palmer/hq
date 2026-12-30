import type {
  ApprovalIntent,
  ApprovalProvider,
  Reauthentication,
} from "@/lib/recipes/agent-approval-machine-contract";
import type { AgentApprovalStateConfig } from "@/lib/recipes/agent-approval-machine-setup";

export const reauthenticationState = {
  initial: "ready",
  states: {
    ready: {
      on: {
        SELECT_PROVIDER: {
          guard: "providerIsAvailable",
          target: "startingOAuth",
          actions: "selectProvider",
        },
        CANCEL_REAUTHENTICATION: {
          target: "#agentApproval.active.workflow.review",
          actions: "cancelReauthentication",
        },
      },
    },
    startingOAuth: {
      invoke: {
        id: "startOAuth",
        src: "startOAuth",
        input: ({ context }) => ({
          intent: context.intent as ApprovalIntent,
          pending: {
            ...(context.intent as ApprovalIntent),
            action: (context.reauthentication as Reauthentication).action,
            createdAt: Date.now(),
            provider: context.pendingProvider as ApprovalProvider,
            userId: (context.reauthentication as Reauthentication).userId,
          },
        }),
        onDone: {
          target: "ready",
          actions: "storeOAuthResult",
        },
        onError: {
          target: "ready",
          actions: "storeOAuthError",
        },
      },
    },
  },
} satisfies AgentApprovalStateConfig;
