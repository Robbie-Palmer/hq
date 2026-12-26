import { settle, sumAmounts } from "finance-money";
import type { AccountDetailView } from "./assetTrackerViews";
import type { Currency } from "./currency";
import type {
  PortfolioFinancialIndependence,
  SpendingForecastBasis,
} from "./portfolioReconciliation";
import type { TrackedMortgage } from "./projectionMortgage";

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

type CurrentSpending = Pick<
  PortfolioFinancialIndependence,
  | "annualCashFlowWhileMortgage"
  | "representativeAnnualCurrentExpenditure"
  | "mortgageCashFlow"
>;

export function currentCashRequirement(spending: CurrentSpending) {
  // The reconciled schedule already includes other loans. A smaller new
  // instalment replaces the historical mortgage payment just as a larger one does.
  const scheduled = spending.annualCashFlowWhileMortgage;
  const current = spending.representativeAnnualCurrentExpenditure;
  if (scheduled == null) return current;
  return spending.mortgageCashFlow || current == null
    ? scheduled
    : Math.max(current, scheduled);
}

export function retirementSpending(
  spending: CurrentSpending &
    Pick<PortfolioFinancialIndependence, "reconciledAnnualCurrentExpenditure">,
) {
  const current = currentCashRequirement(spending);
  return current != null && current > 0
    ? current
    : spending.reconciledAnnualCurrentExpenditure;
}

function activeOn(flow: RecurringFlow, date: string) {
  return flow.startDate <= date && (!flow.endDate || date <= flow.endDate);
}

export function isOngoingPayment(flow: RecurringFlow) {
  return flow.projection?.kind !== "payroll" || !flow.endDate;
}

export function retirementPayments(
  accounts: readonly Pick<
    AccountDetailView,
    "id" | "name" | "taxWrapper" | "latestBalance"
  >[],
  receipts: readonly RecurringFlow[],
  date: string,
) {
  const destinations = new Map(accounts.map((a) => [a.id, a]));
  const excluded = new Set<string>();
  const recurringFlows = receipts.filter((flow) => {
    if (!activeOn(flow, date)) return false;
    if (
      flow.compensationKind !== "employeePension" &&
      flow.compensationKind !== "employerPension"
    )
      return true;
    const target = flow.toAccountId
      ? destinations.get(flow.toAccountId)
      : undefined;
    if (
      target?.taxWrapper === "pension" &&
      Number.isFinite(target.latestBalance)
    )
      return true;
    excluded.add(target?.name ?? flow.name);
    return false;
  });
  return { recurringFlows, excluded: [...excluded] };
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
    if (flow.compensationKind && activeOn(flow, startDate)) {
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

// A saved baseline puts principal in the debt budget and interest and fees in
// ordinary spending. Never deduct a missing principal budget from living costs.
export function includedMortgageSpending(
  mortgages: readonly TrackedMortgage[],
  basis?: SpendingForecastBasis,
) {
  const total = sumAmounts(...mortgages.map((m) => m.annualRequiredCashFlow));
  if (!basis?.baselineId) return settle(total);
  const principal = sumAmounts(...mortgages.map((m) => m.annualPrincipal));
  const ordinary = sumAmounts(
    basis.annualEssentialSpending ?? 0,
    basis.annualDiscretionarySpending ?? 0,
  );
  // A rate credit can reduce the cash payment below the principal repaid.
  const costs = Math.max(0, sumAmounts(total, -principal));
  const budgeted = sumAmounts(
    Math.min(principal, basis.annualDebtCashFlow ?? 0),
    Math.min(ordinary, costs),
  );
  return settle(Math.min(total, budgeted));
}
