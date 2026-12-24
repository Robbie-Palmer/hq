"use client";

import { Button } from "@hq/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import { Input } from "@hq/ui/input";
import Link from "next/link";
import { useMemo, useState } from "react";
import {
  type AccountDetailView,
  calculateMortgageOptions,
  type MortgageCalculatorAssumptions,
  type MortgageScenarioSource,
  monthlyAmount,
  mortgageCalculatorRateChanges,
  type RecurringFlow,
} from "@/personal-finance-app/domain";
import { formatCurrency, todayIsoDate } from "@/personal-finance-app/lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { MortgageCalculatorControls } from "./mortgage-calculator-controls";
import { buildMortgageCalculatorModel } from "./mortgage-calculator-model";
import {
  MortgageCalculatorHighlights,
  MortgageDepositComparison,
  MortgageRateStress,
  MortgageScheduleDetails,
} from "./mortgage-calculator-results";
import { MortgagePaymentTimeline } from "./mortgage-timeline";

function describeSource(
  source: MortgageScenarioSource,
  accountDetails: AccountDetailView[],
): string {
  const accountNames = new Map(
    accountDetails.map((account) => [account.id, account.name]),
  );
  const names = [source.mortgageAccountId, source.propertyAccountId]
    .filter((id): id is string => id != null)
    .map((id) => accountNames.get(id) ?? id);
  if (names.length === 0) return "Hypothetical mortgage";
  const snapshot =
    source.snapshotDate == null ? "" : ` at ${source.snapshotDate}`;
  return `${names.join(" and ")}${snapshot}`;
}

function completeMortgage(
  account: AccountDetailView | undefined,
): AccountDetailView | undefined {
  return account?.mortgageTerms == null ? undefined : account;
}

function startingSourceLabel(input: {
  accountDetails: AccountDetailView[];
  defaultLabel: string;
  editedSource: MortgageScenarioSource | null;
  mortgageAccount: AccountDetailView | undefined;
}): string {
  if (input.editedSource != null) {
    return describeSource(input.editedSource, input.accountDetails);
  }
  if (
    input.mortgageAccount != null &&
    input.mortgageAccount.mortgageTerms == null
  ) {
    return `Example assumptions until ${input.mortgageAccount.name} is set up`;
  }
  return input.defaultLabel;
}

function MortgageSetupNotices({
  mortgage,
  mortgageAccount,
  rateAvailable,
}: Readonly<{
  mortgage: AccountDetailView | undefined;
  mortgageAccount: AccountDetailView | undefined;
  rateAvailable: boolean;
}>) {
  return (
    <>
      {mortgageAccount != null && mortgageAccount.mortgageTerms == null && (
        <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
          <p className="font-medium">
            Finish setting up {mortgageAccount.name}
          </p>
          <p className="mt-1 text-muted-foreground">
            Add its next payment date and remaining term before using its
            balance in mortgage modelling. The account&apos;s interest rate and
            linked property are already available.
          </p>
          <Button asChild className="mt-3" size="sm" variant="outline">
            <Link href={`/assettracker/accounts?account=${mortgageAccount.id}`}>
              Enter mortgage terms
            </Link>
          </Button>
        </div>
      )}
      {mortgage != null && !rateAvailable && (
        <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
          <p className="font-medium">
            Add {mortgage.name}&apos;s current interest rate
          </p>
          <p className="mt-1 text-muted-foreground">
            The account currently has a 0% rate, so a repayment figure would
            only divide the balance across the remaining months. Payments and
            interest stay hidden until you enter the real rate.
          </p>
          <Button asChild className="mt-3" size="sm" variant="outline">
            <Link href={`/assettracker/accounts?account=${mortgage.id}`}>
              Enter mortgage rate
            </Link>
          </Button>
        </div>
      )}
    </>
  );
}

function MortgageModelExplanation({
  assumptions,
  existingMortgage,
  mortgageBalance,
  money,
  rateAvailable,
  recordedMortgagePayment,
}: Readonly<{
  assumptions: MortgageCalculatorAssumptions;
  existingMortgage: boolean;
  mortgageBalance: number;
  money: (value: number) => string;
  rateAvailable: boolean;
  recordedMortgagePayment: RecurringFlow | undefined;
}>) {
  if (!existingMortgage) return null;
  return (
    <>
      {rateAvailable && (
        <p className="text-sm text-muted-foreground">
          The modelled payment uses the {money(mortgageBalance)} balance,{" "}
          {(assumptions.initialAnnualRate * 100).toFixed(2)}% interest, and{" "}
          {Number((assumptions.termMonths / 12).toFixed(1))} years remaining.
          {recordedMortgagePayment != null && (
            <>
              {" "}
              Your saved cash-flow payment is{" "}
              {money(monthlyAmount(recordedMortgagePayment, -mortgageBalance))}{" "}
              per month.
            </>
          )}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Investments retained is your current withdrawal capital after any extra
        mortgage repayment in the selected LTV option. Your existing home equity
        is not deducted again. The comparison includes a 60% LTV option.
      </p>
    </>
  );
}

const selectCalculator = selectAssetTrackerFields(
  "accountDetails",
  "baseCurrency",
  "housingPlanningPosition",
  "mortgageScenarios",
  "recurringFlows",
  "household",
  "saveMortgageScenario",
);

function timelineAccount(
  account: AccountDetailView | undefined,
  through: string | undefined,
  saved: boolean,
) {
  if (!account || !through) return account;
  const terms = account.mortgageTerms;
  return {
    ...account,
    snapshots: account.snapshots.filter(({ date }) => date <= through),
    mortgageTerms:
      saved && terms
        ? {
            ...terms,
            recordedPayments: terms.recordedPayments?.filter(
              ({ date }) => date <= through,
            ),
          }
        : terms,
  };
}

function useMortgageCalculatorState() {
  const {
    accountDetails = [],
    baseCurrency,
    housingPlanningPosition,
    mortgageScenarios = [],
    recurringFlows = [],
    household,
    saveMortgageScenario,
  } = useAssetTracker(selectCalculator);
  const mortgageAccount = accountDetails.find(
    (account) =>
      account.assetType === "mortgage" &&
      account.isOpen &&
      account.latestBalance != null,
  );
  const property = accountDetails.find(
    (account) => account.id === mortgageAccount?.linkedAccountId,
  );
  const mortgage = completeMortgage(mortgageAccount);
  const defaults = useMemo(
    () =>
      buildMortgageCalculatorModel({
        asOfDate: housingPlanningPosition?.asOfDate ?? todayIsoDate(),
        mortgage,
        property,
        position: housingPlanningPosition,
      }),
    [housingPlanningPosition, mortgage, property],
  );
  const [editedAssumptions, setEditedAssumptions] =
    useState<MortgageCalculatorAssumptions | null>(null);
  const [editedSource, setEditedSource] =
    useState<MortgageScenarioSource | null>(null);
  const [scenarioName, setScenarioName] = useState("Mortgage plan");
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const assumptions = editedAssumptions ?? defaults.assumptions;
  const source = editedSource ?? defaults.source;
  const historyAccount = accountDetails.find(
    (account) => account.id === source.mortgageAccountId,
  );
  const recordedMortgagePayment = recurringFlows.find(
    (flow) =>
      flow.toAccountId === source.mortgageAccountId &&
      flow.startDate <= assumptions.firstPaymentDate &&
      (flow.endDate == null || flow.endDate >= assumptions.firstPaymentDate),
  );
  const existingMortgage =
    source.mortgageAccountId != null && source.propertyAccountId != null;
  const rateAvailable =
    !existingMortgage ||
    assumptions.initialAnnualRate > 0 ||
    (historyAccount?.expectedAnnualReturn ?? 0) > 0 ||
    historyAccount?.expectedReturnChanges?.some(
      ({ date }) => date <= assumptions.firstPaymentDate,
    ) === true;
  const sourceLabel = startingSourceLabel({
    accountDetails,
    defaultLabel: defaults.sourceLabel,
    editedSource,
    mortgageAccount,
  });
  const result = useMemo(
    () => calculateMortgageOptions(assumptions),
    [assumptions],
  );
  const money = (value: number) =>
    formatCurrency(Math.round(value), baseCurrency);

  async function save(recordDecision: boolean) {
    setSaveState("saving");
    try {
      await saveMortgageScenario({
        name: scenarioName,
        assumptions,
        source,
        recordDecision,
      });
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }

  function loadScenario(scenario: (typeof mortgageScenarios)[number]) {
    setEditedAssumptions(scenario.assumptions);
    setEditedSource(scenario.source);
    setScenarioName(scenario.name);
    setSaveState("idle");
  }

  const historyThrough = source.snapshotDate;

  const scope =
    household?.activeScope.kind === "household"
      ? "Showing the full household mortgage."
      : "Showing this person’s share of mortgage payments and balances.";
  return {
    assumptions,
    baseCurrency,
    existingMortgage,
    loadScenario,
    money,
    mortgage,
    mortgageAccount,
    scopeLabel:
      historyAccount && household?.members.length > 1 ? scope : undefined,
    timelineAccount: timelineAccount(
      historyAccount,
      historyThrough,
      editedSource != null,
    ),
    mortgageScenarios,
    rateAvailable,
    recordedMortgagePayment,
    recurringFlows,
    result,
    save,
    saveState,
    scenarioName,
    setEditedAssumptions,
    setSaveState,
    setScenarioName,
    sourceLabel,
  };
}

type CalculatorProps = Readonly<{
  state: ReturnType<typeof useMortgageCalculatorState>;
}>;

function MortgageOverview({ state }: CalculatorProps) {
  return (
    <>
      <MortgageSetupNotices
        mortgage={state.mortgage}
        mortgageAccount={state.mortgageAccount}
        rateAvailable={state.rateAvailable}
      />
      <div className="rounded-md border p-3 text-sm">
        <p className="text-xs text-muted-foreground">Starting facts</p>
        <p className="mt-1 font-medium">{state.sourceLabel}</p>
      </div>
      <MortgageCalculatorHighlights
        existingMortgage={state.existingMortgage}
        rateAvailable={state.rateAvailable}
        result={state.result}
        money={state.money}
      />
      <MortgageModelExplanation
        assumptions={state.assumptions}
        existingMortgage={state.existingMortgage}
        mortgageBalance={state.result.selected.openingLoan}
        money={state.money}
        rateAvailable={state.rateAvailable}
        recordedMortgagePayment={state.recordedMortgagePayment}
      />
      {state.result.selected.fundingShortfall > 0 && (
        <p className="rounded-md border border-destructive/50 p-3 text-sm text-destructive">
          This option needs{" "}
          {state.money(state.result.selected.fundingShortfall)} more upfront
          funding.
        </p>
      )}
      <MortgageCalculatorControls
        assumptions={state.assumptions}
        onChange={(next) => {
          state.setEditedAssumptions(next);
          state.setSaveState("idle");
        }}
      />
    </>
  );
}

function MortgageProjections({ state }: CalculatorProps) {
  return (
    <>
      {state.rateAvailable || state.timelineAccount?.snapshots.length ? (
        <div className="space-y-3">
          {state.scopeLabel && (
            <p className="text-sm text-muted-foreground">{state.scopeLabel}</p>
          )}
          <MortgagePaymentTimeline
            schedule={state.rateAvailable ? state.result.selected.schedule : []}
            currency={state.baseCurrency}
            account={state.timelineAccount}
            recurringFlows={state.recurringFlows}
            modelRateChanges={
              state.rateAvailable
                ? mortgageCalculatorRateChanges(state.assumptions)
                : []
            }
          />
          {state.rateAvailable && (
            <MortgageScheduleDetails
              result={state.result}
              money={state.money}
            />
          )}
        </div>
      ) : null}
      <div className="grid min-w-0 gap-6 lg:grid-cols-2">
        <MortgageDepositComparison
          existingMortgage={state.existingMortgage}
          rateAvailable={state.rateAvailable}
          result={state.result}
          money={state.money}
        />
        {state.rateAvailable && (
          <MortgageRateStress result={state.result} money={state.money} />
        )}
      </div>
    </>
  );
}

function SavedMortgageScenarios({ state }: CalculatorProps) {
  return (
    <>
      {state.mortgageScenarios.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Saved scenarios
          </p>
          <div className="flex flex-wrap gap-2">
            {state.mortgageScenarios.map((scenario) => (
              <Button
                key={scenario.id}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => state.loadScenario(scenario)}
              >
                {scenario.name}
              </Button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function MortgageScenarioEditor({ state }: CalculatorProps) {
  return (
    <div className="space-y-3 rounded-md border p-4">
      <div>
        <h3 className="text-sm font-medium">Save this scenario</h3>
        <p className="text-xs text-muted-foreground">
          The saved copy keeps the source account and snapshot date. A recorded
          decision also appears on the Decisions page.
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          aria-label="Scenario name"
          value={state.scenarioName}
          onChange={(event) => {
            state.setScenarioName(event.target.value);
            state.setSaveState("idle");
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={
            state.saveState === "saving" || state.scenarioName.trim() === ""
          }
          onClick={() => void state.save(false)}
        >
          Save scenario
        </Button>
        <Button
          type="button"
          disabled={
            state.saveState === "saving" || state.scenarioName.trim() === ""
          }
          onClick={() => void state.save(true)}
        >
          Record decision
        </Button>
      </div>
      {state.saveState === "saved" && (
        <p className="text-xs text-muted-foreground">
          Saved to your household.
        </p>
      )}
      {state.saveState === "error" && (
        <p className="text-xs text-destructive">
          The scenario could not be saved.
        </p>
      )}

      <SavedMortgageScenarios state={state} />
    </div>
  );
}

export function MortgageCalculator() {
  const state = useMortgageCalculatorState();

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Mortgage calculator</CardTitle>
        <CardDescription>
          Compare deposits, repayment terms, rate changes, and overpayments.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 px-4 sm:px-6">
        <MortgageOverview state={state} />
        <MortgageProjections state={state} />
        <MortgageScenarioEditor state={state} />
      </CardContent>
    </Card>
  );
}
