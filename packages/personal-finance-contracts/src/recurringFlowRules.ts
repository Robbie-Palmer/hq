import type { RefinementCtx } from "zod";

type RecurringFlowDefinition = {
  amount?: number;
  compensationKind?: string | null;
  conversion?: {
    received: { currency: string };
    fee?: { currency: string };
  };
  currency: string;
  endDate?: string;
  formula?: object;
  frequency: string;
  fromAccountId?: string;
  grossAmount?: number;
  startDate?: string;
  toAccountId?: string;
};

function checkConversion(flow: RecurringFlowDefinition, issues: string[]): void {
  if (flow.conversion != null) {
    if (flow.formula != null) {
      issues.push("Formula payments cannot use a currency conversion");
    }
    if (flow.toAccountId == null) {
      issues.push("A currency conversion needs a destination account");
    }
    if (flow.conversion.received.currency === flow.currency) {
      issues.push("Converted money must use a different currency");
    }
    if (flow.conversion.fee != null && flow.conversion.fee.currency !== flow.currency) {
      issues.push("Conversion fees must use the sent currency");
    }
  }
}

function checkCompensation(flow: RecurringFlowDefinition, issues: string[]): void {
  if (
    flow.compensationKind != null &&
    (flow.fromAccountId != null || flow.toAccountId == null || flow.amount == null || flow.formula != null)
  ) {
    issues.push("Compensation must be a fixed amount entering an account from outside the portfolio");
  }
  if (
    flow.grossAmount != null &&
    (flow.compensationKind !== "takeHomeIncome" || flow.amount == null || flow.grossAmount < flow.amount)
  ) {
    issues.push("Gross amount is only valid for take-home income and cannot be less than take-home pay");
  }
}

export function recurringFlowDefinitionIssues(flow: RecurringFlowDefinition): string[] {
  const issues: string[] = [];
  if (flow.fromAccountId == null && flow.toAccountId == null) {
    issues.push("A flow needs a source or a destination account");
  } else if (flow.fromAccountId === flow.toAccountId) {
    issues.push("Source and destination must differ");
  }
  if ((flow.amount != null) === (flow.formula != null)) {
    issues.push("Provide either a fixed amount or a formula");
  }
  if (flow.formula != null && flow.frequency !== "monthly") {
    issues.push("Formula payments must use a monthly frequency");
  }
  if (flow.startDate != null && flow.endDate != null && flow.endDate < flow.startDate) {
    issues.push("End date precedes start date");
  }
  checkConversion(flow, issues);
  checkCompensation(flow, issues);
  return issues;
}

export function validateRecurringFlowDefinition(flow: RecurringFlowDefinition, context: RefinementCtx): void {
  for (const message of recurringFlowDefinitionIssues(flow)) {
    context.addIssue({ code: "custom", message });
  }
}
