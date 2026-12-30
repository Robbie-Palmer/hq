import { type InspectionEvent, isMachineSnapshot } from "xstate";

export type AgentApprovalTrace = {
  format: () => string;
  inspect: (event: InspectionEvent) => void;
  lines: readonly string[];
};

export function createAgentApprovalTrace(
  label = "agent approval",
): AgentApprovalTrace {
  const lines: string[] = [];
  const record = (line: string) => {
    lines.push(line);
    if (lines.length > 60) lines.shift();
  };
  return {
    lines,
    inspect(event) {
      if (event.actorRef.sessionId !== event.rootId) return;
      if (event.type === "@xstate.event") {
        record(`event ${event.event.type}`);
      }
      if (
        event.type === "@xstate.snapshot" &&
        isMachineSnapshot(event.snapshot)
      ) {
        record(
          `transition ${event.event.type} -> ${JSON.stringify(event.snapshot.value)}`,
        );
      }
    },
    format: () => `${label} trace:\n${lines.join("\n")}`,
  };
}
