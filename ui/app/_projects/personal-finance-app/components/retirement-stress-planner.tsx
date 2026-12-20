"use client";

import { useMemo } from "react";
import {
  activeSpendingBaseline,
  annualOrdinarySpending,
  type Currency,
  forecastAccessPolicy,
  type RetirementProjectionRangeComparison,
} from "@/app/_projects/personal-finance-app/domain";
import { formatCurrency } from "@/app/_projects/personal-finance-app/lib";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { RetirementStressAssumptions } from "./retirement-stress-assumptions";
import {
  calculateRetirementStressComparison,
  type RetirementPlannerAccount,
  useStoredRetirementStressDraft,
} from "./retirement-stress-planner-model";
import { RetirementStressResults } from "./retirement-stress-results";

const selectRetirementStressPlanner = selectAssetTrackerFields(
  "spendingBaselines",
  "accountDetails",
  "baseCurrency",
);

function defaultAnnualSpending(input: {
  spendingBaselines: ReturnType<typeof useAssetTracker>["spendingBaselines"];
  startDate: string;
}): number {
  const baseline = activeSpendingBaseline(
    input.spendingBaselines ?? [],
    input.startDate,
  );
  return baseline == null ? 36_000 : annualOrdinarySpending(baseline);
}

function LifetimeIsaAccess({
  accounts,
}: Readonly<{ accounts: RetirementPlannerAccount[] }>) {
  return accounts
    .filter((account) => account.taxWrapper === "lifetime-isa")
    .map((account) => {
      const policy = forecastAccessPolicy(account);
      let message =
        "Add a sole owner and their birth month to estimate access.";
      if (policy?.canFundOrdinarySpending) {
        message = `Estimated access from ${policy.accessibleFromDate} before any withdrawal delay. The forecast uses the month the owner turns 60 as the earliest date.`;
      } else if (account.accessPolicy?.canFundOrdinarySpending === false) {
        message = "Withdrawals are disabled by the saved policy.";
      }
      return (
        <p className="text-sm text-muted-foreground" key={account.id}>
          <strong className="block">Lifetime ISA · {account.name}</strong>
          {message}
        </p>
      );
    });
}

function HouseholdAccountSummary({
  accounts,
  currency,
}: Readonly<{ accounts: RetirementPlannerAccount[]; currency: Currency }>) {
  const balance = accounts.reduce(
    (sum, account) => sum + (account.latestBalance ?? 0),
    0,
  );
  return (
    <div className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">
      <p>
        Uses {accounts.length} open household accounts in {currency} with a
        current net balance of {formatCurrency(balance, currency)}. Unvalued
        records do not fund withdrawals.
      </p>
      <LifetimeIsaAccess accounts={accounts} />
    </div>
  );
}

function PlannerResults({
  comparison,
  currency,
  error,
}: Readonly<{
  comparison: RetirementProjectionRangeComparison | null;
  currency: Currency;
  error: string | null;
}>) {
  if (error != null) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {error}
      </p>
    );
  }
  return comparison == null ? null : (
    <RetirementStressResults comparison={comparison} currency={currency} />
  );
}

export function RetirementStressPlanner() {
  const tracker = useAssetTracker(selectRetirementStressPlanner);
  const currentMonth = `${new Date().toISOString().slice(0, 7)}-01`;
  const [draft, setDraft] = useStoredRetirementStressDraft(
    defaultAnnualSpending({
      spendingBaselines: tracker.spendingBaselines,
      startDate: currentMonth,
    }),
  );
  const accounts = (tracker.accountDetails ?? []).filter(
    (account) => account.isOpen && account.currency === tracker.baseCurrency,
  );
  const { comparison, error } = useMemo(
    () => calculateRetirementStressComparison({ draft, accounts }),
    [accounts, draft],
  );

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h2>Retirement stress ranges</h2>
        </CardTitle>
        <CardDescription>
          Named deterministic scenarios, saved in this browser. They are
          comparisons, not probability forecasts.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <HouseholdAccountSummary
          accounts={accounts}
          currency={tracker.baseCurrency}
        />
        {accounts.length === 0 && (
          <p className="text-sm text-destructive" role="alert">
            No household accounts have a current balance in the selected
            currency. The tables will show unfunded spending only.
          </p>
        )}
        <RetirementStressAssumptions draft={draft} setDraft={setDraft} />
        <PlannerResults
          comparison={comparison}
          currency={tracker.baseCurrency}
          error={error}
        />
        <p className="text-xs text-muted-foreground">
          Flat withdrawal tax rates are explicit scenario inputs. Account-level
          access policies take precedence. Unsupported tax or access cases stay
          restricted instead of being treated as spendable cash.
        </p>
      </CardContent>
    </Card>
  );
}
