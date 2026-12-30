import type { AgentDetail } from "@/lib/api/agents";
import type { AgentApprovalStateConfig } from "@/lib/recipes/agent-approval-machine-setup";

export const requestRegion = {
  initial: "routing",
  states: {
    routing: {
      always: [
        { guard: "hasAgent", target: "loadingHost" },
        { target: "failed" },
      ],
    },
    loadingHost: {
      invoke: {
        id: "loadHost",
        src: "loadHost",
        input: ({ context }) => ({
          hostId: (context.agent as AgentDetail).hostId,
        }),
        onDone: { target: "ready", actions: "storeHost" },
        onError: { target: "ready" },
      },
    },
    ready: {},
    failed: {},
  },
} satisfies AgentApprovalStateConfig;
