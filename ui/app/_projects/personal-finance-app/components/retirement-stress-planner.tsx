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
import {
  pensionAccessDate,
  restrictedInvestment,
} from "../domain/forecastAccess";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { RetirementStressAssumptions } from "./retirement-stress-assumptions";
import {
  calculateRetirementStressComparison,
  type RetirementPlannerAccount,
  retirementAccounts,
  useStoredRetirementStressDraft,
} from "./retirement-stress-planner-model";
import { RetirementStressResults } from "./retirement-stress-results";

const selectRetirementStressPlanner = selectAssetTrackerFields(
  "spendingBaselines",
  "accountDetails",
  "recurringFlows",
  "household",
  "householdAccounts",
  "baseCurrency",
);

function retirementInputs(
  tracker: ReturnType<typeof selectRetirementStressPlanner>,
  date: string,
) {
  const recurringFlows = tracker.recurringFlows?.filter(
    (flow) =>
      (flow.conversion?.received.currency ?? flow.currency) ===
      tracker.baseCurrency,
  );
  return {
    accounts: retirementAccounts({ ...tracker, recurringFlows }, date),
    recurringFlows,
  };
}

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

function pensionAccessMessage(
  account: RetirementPlannerAccount,
  override: string,
) {
  const date = pensionAccessDate(account, override);
  if (account.accessPolicy) {
    if (!date) return "Locked by the account rules.";
    return `Account access date ${date} before any withdrawal delay.`;
  }
  if (override) return `Using the plan override of ${override}.`;
  const estimate = account.estimatedAccess;
  if (estimate)
    return `${estimate.owner} · estimated access from ${estimate.date} (age ${estimate.age}).`;
  return account.currency === "GBP"
    ? "Locked. Add a sole owner and birth month or enter an override."
    : "Locked. Enter an access date for this currency.";
}

function PrivatePensionAccess({
  accounts,
  override,
}: Readonly<{ accounts: RetirementPlannerAccount[]; override: string }>) {
  const pensions = accounts.filter((a) => a.taxWrapper === "pension");
  if (!pensions.length) return null;
  return (
    <div className="space-y-2">
      {pensions.map((account) => (
        <p key={account.id}>
          <strong className="block">Private pension · {account.name}</strong>
          {account.inferredPension &&
            "Treated as a pension because of recorded pension contributions. "}
          {pensionAccessMessage(account, override)}
        </p>
      ))}
      {pensions.length > 1 && (
        <p>
          We split planned employee and employer contributions separately using
          recurring payments received in the plan currency and active at the
          projection start.
        </p>
      )}
      {!override && pensions.some((a) => a.estimatedAccess) && (
        <p>
          For GBP pensions we assume UK rules and use the start of the birthday
          month. The minimum age rises from 55 to 57 on 6 April 2028. We use 57
          for anyone born in April 1971 or later to model uninterrupted access.
          Check your scheme for protected ages and benefits already in payment.
        </p>
      )}
    </div>
  );
}

function HouseholdAccountSummary({
  accounts,
  currency,
  override,
}: Readonly<{
  accounts: RetirementPlannerAccount[];
  currency: Currency;
  override: string;
}>) {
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
      {accounts
        .filter((a) => a.latestBalance != null && restrictedInvestment(a))
        .map((account) => (
          <p key={account.id}>
            <strong>{account.name}</strong> stays in net worth but cannot fund
            spending under its current access rules.
          </p>
        ))}
      <PrivatePensionAccess accounts={accounts} override={override} />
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
  const inputs = useMemo(
    () => retirementInputs(tracker, draft.startDate),
    [tracker, draft.startDate],
  );
  const { accounts } = inputs;
  const { comparison, error } = useMemo(
    () => calculateRetirementStressComparison({ draft, ...inputs }),
    [draft, inputs],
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
          override={draft.pensionAccessOverride}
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
