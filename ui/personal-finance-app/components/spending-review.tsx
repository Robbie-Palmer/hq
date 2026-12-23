"use client";

import type { Currency, PortfolioReconciliationPeriod } from "../domain";
import { PeriodReconciliation } from "./period-reconciliation";
import { SpendingBaselineManager } from "./spending-baseline-manager";

export function EmptyReconciliation({
  hasIncome,
}: Readonly<{ hasIncome: boolean }>) {
  return (
    <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
      {hasIncome
        ? "Income is saved. Add complete account balances at the start and end of an income period to estimate spending."
        : "Add period income history to estimate spending and a financial independence target. Include account balances and any deposits or withdrawals for the same period."}
    </p>
  );
}

export function SpendingReview({
  periods,
  currency,
  hasIncome,
}: Readonly<{
  periods: readonly PortfolioReconciliationPeriod[];
  currency: Currency;
  hasIncome: boolean;
}>) {
  return (
    <>
      <SpendingBaselineManager />
      {periods.length > 0 ? (
        <PeriodReconciliation periods={periods} currency={currency} />
      ) : (
        <EmptyReconciliation hasIncome={hasIncome} />
      )}
    </>
  );
}
