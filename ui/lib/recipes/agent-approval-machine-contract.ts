import type { AgentDetail, AgentHost } from "@/lib/api/agents";

export type ApprovalAction = "approve" | "deny";
export type ApprovalProvider = "google" | "github";

export type ApprovalIntent = {
  agentId: string;
  code: string;
};

export type ApprovalSession = {
  email: string;
  userId: string;
};

export type PendingReauthentication = ApprovalIntent & {
  action: ApprovalAction;
  createdAt: number;
  provider: ApprovalProvider;
  userId: string;
};

export type ApprovalPageState = {
  error: string | null;
  intent: ApprovalIntent | null;
  reauthentication: PendingReauthentication | null;
  resume: boolean;
};

export type Reauthentication = {
  action: ApprovalAction;
  providers: ApprovalProvider[];
  userId: string;
};

export type AgentApprovalContext = {
  action: ApprovalAction | null;
  agent: AgentDetail | null;
  error: string | null;
  host: AgentHost | null;
  intent: ApprovalIntent | null;
  pendingProvider: ApprovalProvider | null;
  reauthentication: Reauthentication | null;
  resumeAction: PendingReauthentication | null;
  session: ApprovalSession | null;
  sessionPending: boolean;
};

export type AgentApprovalInput = {
  session: ApprovalSession | null;
  sessionPending: boolean;
};

export type AgentApprovalEvent =
  | {
      type: "SESSION_CHANGED";
      session: ApprovalSession | null;
      pending: boolean;
    }
  | { type: "APPROVE" }
  | { type: "DENY" }
  | { type: "SELECT_PROVIDER"; provider: ApprovalProvider }
  | { type: "CANCEL_REAUTHENTICATION" }
  | { type: "CANCEL" };

export type OAuthResult = { error: string | null };

export class ReauthenticationRequiredError extends Error {
  constructor(message = "Confirm your identity to continue.") {
    super(message);
    this.name = "ReauthenticationRequiredError";
  }
}
