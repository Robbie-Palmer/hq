import { settle } from "finance-money";
import type { AccountDetailView } from "./assetTrackerViews";
import type { Currency } from "./currency";

import {
  type CompensationKind,
  monthlyReceivedAmount,
  type RecurringFlow,
} from "./recurringFlow";

type PlannerSource = {
  accountDetails: readonly Pick<
    AccountDetailView,
    "id" | "isOpen" | "currency"
  >[];
  recurringFlows: readonly RecurringFlow[];
  baseCurrency: Currency;
};

// Keep historical receipts for pension identification. Only current payments
// supply the annual amounts and the allocation between pension accounts.
export function retirementReceipts(source: PlannerSource) {
  const open = new Set(
    source.accountDetails
      .filter((a) => a.isOpen && a.currency === source.baseCurrency)
      .map((a) => a.id),
  );
  return source.recurringFlows.filter(
    (flow) =>
      flow.toAccountId &&
      open.has(flow.toAccountId) &&
      (flow.conversion?.received.currency ?? flow.currency) ===
        source.baseCurrency,
  );
}

export function retirementDefaults(
  startDate: string,
  spending: number | null,
  receipts: readonly RecurringFlow[],
) {
  const totals: Record<CompensationKind, number> = {
    takeHomeIncome: 0,
    sideIncome: 0,
    employeePension: 0,
    employerPension: 0,
  };
  for (const flow of receipts) {
    if (
      flow.compensationKind &&
      flow.startDate <= startDate &&
      (!flow.endDate || startDate <= flow.endDate)
    ) {
      totals[flow.compensationKind] += monthlyReceivedAmount(flow) * 12;
    }
  }
  return {
    startDate,
    annualSpending: settle(Math.max(0, spending ?? 0)),
    annualNetEmploymentIncome: settle(
      totals.takeHomeIncome + totals.sideIncome,
    ),
    annualEmployeePensionContribution: settle(totals.employeePension),
    annualEmployerPensionContribution: settle(totals.employerPension),
  };
}

export type RetirementDefaults = ReturnType<typeof retirementDefaults>;
