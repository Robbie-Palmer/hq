"use client";

import { Button } from "@hq/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import {
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import { useMemo } from "react";
import {
  type Currency,
  forecastAccessPolicy,
} from "@/personal-finance-app/domain";
import {
  formatAccountCurrency,
  formatCurrency,
} from "@/personal-finance-app/lib";
import {
  pensionAccessDate,
  restrictedInvestment,
} from "../domain/forecastAccess";
import { plannedMovements } from "../domain/plannedMovements";
import {
  isOngoingPayment,
  type RetirementDefaults,
  retirementDefaults,
  retirementPayments,
  retirementReceipts,
  retirementSpending,
} from "../domain/retirementDefaults";
import { todayIsoDate } from "../lib/date";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { PlanningTimeSlider } from "./planning-time-slider";
import { RetirementPlanControls } from "./retirement-plan-controls";
import { RetirementStopSearch } from "./retirement-stop-search";
import { RetirementStressAssumptions } from "./retirement-stress-assumptions";
import {
  calculateRetirementStressComparison,
  initialDraft,
  type RetirementPlannerAccount,
  type RetirementStressDraft,
  retirementAccounts,
  retirementDraftKey,
  retirementHousingAccounts,
  retirementMortgagePlan,
  useStoredRetirementStressDraft,
} from "./retirement-stress-planner-model";
import { RetirementStressResults } from "./retirement-stress-results";

const selectRetirementStressPlanner = selectAssetTrackerFields(
  "financialIndependence",
  "withdrawalRate",
  "valuationDate",
  "accountDetails",
  "forecastFlows",
  "recurringFlows",
  "baselineCashFlows",
  "household",
  "householdAccounts",
  "fundScenarios",
  "householdOpenPropertyCount",
  "localDatasetId",
  "retirementDraft",
  "saveRetirementDraft",
  "baseCurrency",
);

type PlannerTracker = ReturnType<typeof selectRetirementStressPlanner>;

function plannerInputs(tracker: PlannerTracker, date: string) {
  const receipts = retirementReceipts({
    ...tracker,
    recurringFlows: tracker.forecastFlows ?? tracker.recurringFlows,
  });
  const accounts = retirementAccounts(
    { ...tracker, recurringFlows: receipts },
    date,
  );
  return { accounts, ...retirementPayments(accounts, receipts, date) };
}

function trackedInputs(tracker: PlannerTracker) {
  const date = tracker.valuationDate ?? todayIsoDate();
  const inputs = plannerInputs(tracker, date);
  const spending = retirementSpending(tracker.financialIndependence);
  const ends = new Set(
    inputs.recurringFlows.flatMap((flow) =>
      !isOngoingPayment(flow) && flow.endDate ? [flow.endDate] : [],
    ),
  );
  const ongoing = inputs.recurringFlows.filter(isOngoingPayment);
  const defaults = retirementDefaults(date, spending, ongoing);
  const continuation = ends.size
    ? {
        dates: [...ends].sort((a, b) => a.localeCompare(b)).join(", "),
        amounts: retirementDefaults(date, spending, inputs.recurringFlows),
      }
    : null;
  return { inputs, defaults, continuation };
}

export function savedRetirementScenarioInput(tracker: PlannerTracker) {
  try {
    const { inputs, defaults } = trackedInputs(tracker);
    const saved = tracker.retirementDraft;
    const stored: RetirementStressDraft =
      saved?.currency === tracker.baseCurrency
        ? {
            ...saved,
            pensionAccessOverride: saved.pensionAccessOverride ?? "",
          }
        : initialDraft(defaults);
    // Current balances supersede the saved opening date. A work change that
    // has already passed becomes an immediate change at the new opening.
    const draft = {
      ...stored,
      startDate: defaults.startDate,
      plannedRetirementDate:
        stored.plannedRetirementDate < defaults.startDate
          ? defaults.startDate
          : stored.plannedRetirementDate,
    };
    if (!inputs.accounts.some((account) => account.latestBalance != null))
      return { error: "Add an opening balance before forecasting property." };
    if (draft.annualSpending <= 0)
      return { error: "Add annual spending before forecasting property." };
    const schedule = retirementMortgagePlan(
      inputs.accounts,
      tracker.financialIndependence.mortgages ?? [],
      { startDate: draft.startDate, valuationDate: defaults.startDate },
      tracker.financialIndependence.spendingBasis,
    );
    const { comparison, error } = calculateRetirementStressComparison({
      draft,
      ...schedule,
      plannedFlows: plannedMovements(
        tracker.baselineCashFlows ?? [],
        tracker.baseCurrency,
        draft.startDate,
      ),
      recurringFlows: inputs.recurringFlows,
      housingAccounts: retirementHousingAccounts(tracker),
    });
    return {
      input: comparison?.stopSearch,
      error: error ?? (comparison ? null : "Check the retirement plan."),
    };
  } catch (cause) {
    return {
      error:
        cause instanceof Error ? cause.message : "Check the retirement plan.",
    };
  }
}

export function useSavedRetirementScenarioInput(enabled = true) {
  const tracker = useAssetTracker(selectRetirementStressPlanner);
  return useMemo(
    () =>
      enabled
        ? savedRetirementScenarioInput(tracker)
        : { input: undefined, error: null },
    [tracker, enabled],
  );
}

function SpendingAssumptions({
  currency,
  mortgage,
}: Readonly<{ currency: Currency; mortgage: number | null }>) {
  return (
    <div className="space-y-2 text-muted-foreground">
      <p>
        Pay and pensions use active payments received in {currency}. Refreshing
        amounts keeps your dates and delayed income.
      </p>
      <p>
        Keep one-off costs out of annual spending. The forecast adds remaining
        payments and receipts in {currency} from active commitments and selected
        decisions after the start date. It excludes items linked to job trials.
      </p>
      <p>
        Receipts go to their named accounts. Bills follow the withdrawal order.
        Monthly pay and pensions become available on the statement date.
      </p>
      {mortgage == null ? (
        <p>
          Current debt payments continue throughout the forecast. Adjust
          spending if they will change.
        </p>
      ) : (
        <p>
          Include {formatAccountCurrency(mortgage, currency)} for scheduled
          mortgages in annual household spending. The forecast replaces this
          amount with payments on their due dates until payoff or sale. It
          assumes earlier instalments were paid and starts with the remaining
          loan balance. After a missed payment, later balances are unreliable.
          The forecast shows the shortfall but excludes arrears interest and
          catch-up payments.
        </p>
      )}
    </div>
  );
}

function PayrollContinuation({
  plan,
}: Readonly<{ plan: ReturnType<typeof useRetirementPlan> }>) {
  const { continuation, editor } = plan;
  if (!continuation) return null;
  const {
    annualNetEmploymentIncome,
    annualEmployeePensionContribution,
    annualEmployerPensionContribution,
  } = continuation.amounts;
  return (
    <div className="space-y-2">
      <p>
        Estimated payroll ends or changes on {continuation.dates}. Tracked
        annual amounts exclude these payments. To model the same pay and pension
        contributions until you change or stop work, replace the annual pay and
        pension fields with the current totals. Staying in work keeps those
        amounts for the full projection.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          editor.setDraft({
            ...editor.draft,
            continueEstimatedPayroll: true,
            annualNetEmploymentIncome,
            annualEmployeePensionContribution,
            annualEmployerPensionContribution,
          })
        }
      >
        Assume estimated payroll continues
      </Button>
    </div>
  );
}

function StartingAmounts({
  defaults,
  mortgage,
  excluded,
  draft,
  apply,
  currency,
}: Readonly<{
  defaults: RetirementDefaults;
  mortgage: number | null;
  excluded: readonly string[];
  draft: RetirementStressDraft;
  apply: (draft: RetirementStressDraft) => void;
  currency: Currency;
}>) {
  const { startDate, ...amounts } = defaults;
  const available = {
    continueEstimatedPayroll: undefined,
    ...amounts,
    annualSpending: amounts.annualSpending || draft.annualSpending,
  };
  const changed = Object.entries(available).some(
    ([key, amount]) => amount !== draft[key as keyof typeof available],
  );
  const money = (amount: number) => formatAccountCurrency(amount, currency);
  return (
    <div className="space-y-2 text-sm">
      <p>Annual amounts from the tracker on {startDate}</p>
      <p>
        Spending{" "}
        {amounts.annualSpending > 0 ? money(amounts.annualSpending) : "unknown"}{" "}
        · Net pay and side income {money(amounts.annualNetEmploymentIncome)} ·
        Employee pension {money(amounts.annualEmployeePensionContribution)} ·
        Employer pension {money(amounts.annualEmployerPensionContribution)}
      </p>
      <SpendingAssumptions currency={currency} mortgage={mortgage} />
      {excluded.length > 0 && (
        <p>
          Excluded pension payments to {excluded.join(", ")} from tracked
          amounts. Add a balance or check the pension destination in Cash flow.
        </p>
      )}
      {changed && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => apply({ ...draft, ...available })}
        >
          Use tracked amounts
        </Button>
      )}
      <WorkChange draft={draft} apply={apply} currency={currency} />
    </div>
  );
}

function WorkChange({
  draft,
  currency,
  apply,
}: Readonly<{
  draft: RetirementStressDraft;
  currency: Currency;
  apply: (draft: RetirementStressDraft) => void;
}>) {
  const start = parseISO(draft.startDate);
  const change = parseISO(draft.plannedRetirementDate);
  const months = differenceInCalendarMonths(change, start);
  const maximum = Math.max(
    0,
    ...draft.assumptionSets.map((a) => a.longevityYears * 12),
  );
  return (
    <section className="space-y-2 text-sm">
      <h3 className="font-semibold">
        Work and spending at the start of the forecast
      </h3>
      {draft.annualSpending > 0 && (
        <PayComparison draft={draft} currency={currency} />
      )}
      <p className="text-muted-foreground">
        The forecast saves leftover income in the first accessible account in
        the withdrawal order, skipping pensions and Lifetime ISAs. If no account
        qualifies, the surplus stays outside the forecast.
      </p>
      {months >= 0 && months <= maximum && maximum > 0 && (
        <PlanningTimeSlider
          label="Stop or reduce work in"
          value={months}
          maximum={maximum}
          display={format(change, "d MMM yyyy")}
          onChange={(month) =>
            apply({
              ...draft,
              plannedRetirementDate: format(
                addMonths(start, month),
                "yyyy-MM-dd",
              ),
            })
          }
        />
      )}
    </section>
  );
}

function PayComparison({
  draft,
  currency,
}: Readonly<{ draft: RetirementStressDraft; currency: Currency }>) {
  const reduced = draft.annualNetEmploymentIncome * draft.lowerIncomeRate;
  const money = (value: number) => formatCurrency(value, currency);
  const gap = Math.round(reduced) - Math.round(draft.annualSpending);
  const direction = gap > 0 ? "above" : "below";
  return (
    <>
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-3">
        <p>{money(draft.annualSpending)}/yr household spending</p>
        <p>{money(draft.annualNetEmploymentIncome)}/yr full take-home pay</p>
        <p>{money(reduced)}/yr reduced take-home pay</p>
      </div>
      <p>
        {gap === 0
          ? "Reduced pay matches spending."
          : `Reduced pay is ${money(Math.abs(gap))}/yr ${direction} spending.`}{" "}
        Full and reduced pay adjust for inflation on each anniversary of the
        projection start.
      </p>
    </>
  );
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
            "Treated as a pension because of pension contributions. "}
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
  tracker: { baseCurrency, withdrawalRate },
  plan: { comparison, error, editor },
}: Readonly<{
  tracker: Pick<PlannerTracker, "baseCurrency" | "withdrawalRate">;
  plan: ReturnType<typeof useRetirementPlan>;
}>) {
  if (error != null) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {error}
      </p>
    );
  }
  return comparison == null ? null : (
    <>
      <RetirementStopSearch
        input={comparison.stopSearch}
        onStop={(plannedRetirementDate) =>
          editor.setDraft((previous) => ({
            ...previous,
            plannedRetirementDate,
          }))
        }
      />
      <RetirementStressResults
        withdrawalRate={withdrawalRate}
        comparison={comparison}
        currency={baseCurrency}
      />
    </>
  );
}

export function RetirementStressPlanner() {
  const tracker = useAssetTracker(selectRetirementStressPlanner);
  const storageKey = retirementDraftKey(
    tracker.household,
    tracker.baseCurrency,
    tracker.localDatasetId,
  );
  return (
    <RetirementPlan
      key={storageKey}
      storageKey={storageKey}
      tracker={tracker}
    />
  );
}

function useRetirementPlan({
  tracker,
  storageKey,
}: Readonly<{ tracker: PlannerTracker; storageKey: string }>) {
  const { inputs, defaults, continuation } = useMemo(
    () => trackedInputs(tracker),
    [tracker],
  );
  const editor = useStoredRetirementStressDraft(defaults, storageKey, tracker);
  const { draft } = editor;
  const { accounts, recurringFlows } = useMemo(
    () =>
      draft.startDate === defaults.startDate
        ? inputs
        : plannerInputs(tracker, draft.startDate),
    [tracker, inputs, defaults.startDate, draft.startDate],
  );
  const housingAccounts = useMemo(
    () => retirementHousingAccounts(tracker),
    [tracker],
  );
  const schedule = useMemo(
    () =>
      retirementMortgagePlan(
        accounts,
        tracker.financialIndependence.mortgages ?? [],
        { startDate: draft.startDate, valuationDate: defaults.startDate },
        tracker.financialIndependence.spendingBasis,
      ),
    [
      accounts,
      tracker.financialIndependence,
      draft.startDate,
      defaults.startDate,
    ],
  );
  const valued = accounts.some((account) => account.latestBalance != null);
  const { comparison, error } = useMemo(
    () =>
      valued && draft.annualSpending > 0
        ? calculateRetirementStressComparison({
            draft,
            ...schedule,
            plannedFlows: plannedMovements(
              tracker.baselineCashFlows ?? [],
              tracker.baseCurrency,
              draft.startDate,
            ),
            recurringFlows,
            housingAccounts,
          })
        : { comparison: null, error: null },
    [
      draft,
      schedule,
      recurringFlows,
      housingAccounts,
      valued,
      tracker.baselineCashFlows,
      tracker.baseCurrency,
    ],
  );

  return {
    defaults,
    continuation,
    mortgage: schedule.mortgage?.includedSpending ?? null,
    editor,
    accounts,
    valued,
    comparison,
    error,
    excluded: inputs.excluded,
  };
}

function RetirementPlan(
  props: Readonly<{ tracker: PlannerTracker; storageKey: string }>,
) {
  const { tracker } = props;
  const plan = useRetirementPlan(props);
  const { draft, setDraft } = plan.editor;
  const { accounts } = plan;
  const assumptions = { draft, setDraft, accounts };
  return (
    <Card id="retirement-stress" className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h2>Retirement stress ranges</h2>
        </CardTitle>
        <CardDescription>
          Compare stopping work, working less and staying in work without
          assigning probabilities. The first month’s income, spending and
          contributions appear one month after your opening balances.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <RetirementPlanControls tracker={tracker} editor={plan.editor} />
        <HouseholdAccountSummary
          accounts={accounts}
          override={draft.pensionAccessOverride}
          currency={tracker.baseCurrency}
        />
        <StartingAmounts
          defaults={plan.defaults}
          mortgage={plan.mortgage}
          excluded={plan.excluded}
          draft={draft}
          apply={setDraft}
          currency={tracker.baseCurrency}
        />
        <PayrollContinuation plan={plan} />
        {!plan.valued && (
          <p role="alert">
            Add a balance to an open account in {tracker.baseCurrency} to see a
            forecast.
          </p>
        )}
        {draft.annualSpending <= 0 && (
          <p>Enter annual household spending above zero to see a forecast.</p>
        )}
        <RetirementStressAssumptions {...assumptions} />
        <PlannerResults tracker={tracker} plan={plan} />
        <p className="text-xs text-muted-foreground">
          Flat withdrawal tax rates are explicit scenario inputs. Account-level
          access policies take precedence. Unsupported tax or access cases stay
          restricted instead of being treated as spendable cash.
        </p>
      </CardContent>
    </Card>
  );
}
