"use client";
import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  type HouseholdScenario,
  RiskMixSchema,
} from "personal-finance-contracts/planner-drafts";
import { useId, useMemo, useState } from "react";
import { statementPayroll } from "../domain/scenarioComparison";
import { planningMembers } from "../domain/statePension";
import { useAssetTracker } from "./asset-tracker-provider";
import { DecisionReport } from "./decision-report";
import { HouseholdAllocation } from "./household-allocation";
import { HousingAlternatives } from "./housing-alternatives";
import { MonthlyOptimiser } from "./monthly-optimiser";
import { ProtectionComparison } from "./protection-comparison";
import { RecordedProperties } from "./recorded-properties";
import { RentalPlanner } from "./rental-planner";
import { SavingSchedule, SavingSummary } from "./saving-schedule";
import { ScenarioEvents } from "./scenario-events";
import {
  availablePensions,
  compareHousehold,
  type ScenarioInput,
  type ScenarioTracker,
  scenarioFields,
} from "./scenario-plan";
import { TimelineComparison } from "./scenario-results";
import { ScenarioStatement } from "./scenario-statement";
import { SippFields } from "./sipp-fields";
import { TimelineLibrary, useTimelineDraft } from "./timeline-library";
import { TimelineMilestones } from "./timeline-milestones";
import { Amount, gbp, monthLabel, selection } from "./tradeoff-fields";

type Person = HouseholdScenario["members"][number];
function DateField({
  label,
  date,
  change,
}: Readonly<{
  label: string;
  date?: string;
  change: (value: string) => void;
}>) {
  const id = useId();
  return (
    <label htmlFor={id} className="grid min-w-0 gap-1 text-xs">
      {label}
      <Input
        id={id}
        type="date"
        className="min-w-0"
        value={date ?? ""}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
function PensionChoice({
  person: m,
  options,
  update,
}: Readonly<{
  person: Person;
  options: ReturnType<typeof availablePensions>;
  update: (patch: Partial<Person>) => void;
}>) {
  const id = useId();
  return (
    <label className="col-span-2 grid min-w-0 gap-1 text-xs" htmlFor={id}>
      <span>Pension account</span>
      <select
        id={id}
        className={selection}
        value={m.pensionAccountId ?? ""}
        onChange={(e) =>
          update({
            pensionAccountId: e.target.value || undefined,
            sipp: undefined,
          })
        }
      >
        <option value="">No pension selected</option>
        {options.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function PersonFields({
  person: m,
  input,
  tracker: t,
  update,
}: Readonly<{
  person: Person;
  input: ScenarioInput;
  tracker: ScenarioTracker;
  update: (patch: Partial<Person>) => void;
}>) {
  const options = availablePensions(input, t, m.memberId);
  return (
    <fieldset className="grid min-w-0 grid-cols-2 items-end gap-3 rounded-lg border p-3">
      <legend className="px-1 font-semibold">
        {t.household.members.find((p) => p.id === m.memberId)?.displayName ??
          "Former member"}
      </legend>
      <Amount
        label="Monthly take-home"
        value={m.monthlyTakeHome}
        onChange={(monthlyTakeHome) => update({ monthlyTakeHome })}
      />
      <DateField
        label="First month off work"
        date={m.stopDate}
        change={(stopDate) => update({ stopDate })}
      />
      <PensionChoice person={m} options={options} update={update} />
      <SippFields person={m} accounts={options} update={update} />
      <Amount
        label="Monthly pension in"
        value={m.monthlyPension}
        onChange={(monthlyPension) => update({ monthlyPension })}
      />
      <Amount
        label="Extra monthly income"
        value={m.monthlyLaterIncome}
        onChange={(monthlyLaterIncome) => update({ monthlyLaterIncome })}
      />
      <DateField
        label="Extra income from"
        date={m.laterIncomeDate}
        change={(value) => update({ laterIncomeDate: value || undefined })}
      />
    </fieldset>
  );
}

type Comparison = ReturnType<typeof compareHousehold>;
function Balances({
  result,
}: Readonly<{ result: NonNullable<Comparison["result"]> }>) {
  return (
    <details>
      <summary className="cursor-pointer">Monthly balances</summary>
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-right text-xs">
          <thead className="sticky top-0 bg-background">
            <tr>
              <th scope="col">Statement</th>
              <th scope="col">Cash</th>
              <th scope="col">Accessible</th>
              <th scope="col">Gap</th>
              <th scope="col">Borrowing</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r, i) => (
              <tr key={r.date}>
                <th scope="row" className="py-1 font-normal">
                  {r.date}
                </th>
                <td>{gbp(result.cashBalances[i] ?? 0)}</td>
                <td>{gbp(r.accessible)}</td>
                <td>{gbp(r.shortfall)}</td>
                <td>{gbp(r.shortfallDebt ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function TaxSummary({
  tax,
}: Readonly<{ tax: NonNullable<Comparison["tax"]> }>) {
  return (
    <>
      {tax.known > 0 && (
        <p>
          Estimated tax on pay uses annual rates for the months worked. Company
          tax and employer NI cover consultancy only.
        </p>
      )}
      {tax.missing > 0 && (
        <p>
          Tax breakdown unavailable for {tax.missing} months of work across the
          household. Net pay still counts.
        </p>
      )}
    </>
  );
}

type Taxes = NonNullable<Comparison["tax"]>;
function payrollRows(before: Taxes, after: Taxes) {
  const amount = (
    tax: Taxes,
    key: "personal" | "ni" | "company" | "employer",
  ) => {
    if (!tax.missing) return gbp(tax[key]);
    return tax.known ? `${gbp(tax[key])} (partial)` : "Unknown";
  };
  const labels = {
    personal: "Income and dividend tax",
    ni: "Employee NI",
    company: "Company tax on consulting",
    employer: "Director’s employer NI",
  };
  return (Object.keys(labels) as (keyof typeof labels)[]).map((key) => [
    labels[key],
    amount(before, key),
    amount(after, key),
  ]);
}
type Summary = NonNullable<Comparison["result"]>["summary"];
function comparisonRows(before: Summary, summary: Summary) {
  const bridge = (s: Summary) =>
    s.bridgeEnd
      ? `${gbp(s.bridgeGap)} until ${monthLabel(s.bridgeEnd)}`
      : "No later access date";
  const gap = (date?: string) => (date ? monthLabel(date) : "None");
  return [
    [
      "First cash depletion",
      gap(before.firstCashGap),
      gap(summary.firstCashGap),
    ],
    ["First spending gap", gap(before.shortfall), gap(summary.shortfall)],
    ["Peak borrowing", gbp(before.peakDebt), gbp(summary.peakDebt)],
    ["Lowest accessible balance", gbp(before.low), gbp(summary.low)],
    ["Spending and instalments", gbp(before.spending), gbp(summary.spending)],
    [
      "Investment, property and withdrawal taxes",
      gbp(before.tax),
      gbp(summary.tax),
    ],
    ["Pension bridge shortfall", bridge(before), bridge(summary)],
    ["Final net worth", gbp(before.netWorth), gbp(summary.netWorth)],
  ];
}
function SavingSearch({
  result,
  editor,
}: Readonly<{
  result: NonNullable<Comparison["result"]>;
  editor: ReturnType<typeof useTimelineDraft>;
}>) {
  const [open, setOpen] = useState(false);
  const { draft, set } = editor;
  return (
    <details
      className="space-y-3 border-t pt-3"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        Compare monthly savings and working hours
      </summary>
      {open && (
        <MonthlyOptimiser
          plan={result.base}
          jointPlan={result.plan}
          rows={result.rows}
          scenario={draft}
          applyWork={(changes) => set({ ...draft, ...changes })}
          change={(optimiser) => set({ ...draft, optimiser })}
          apply={(optimiser, savings) => set({ ...draft, optimiser, savings })}
        />
      )}
    </details>
  );
}

type ResultsProps = Readonly<{
  comparison: Comparison;
  editor: ReturnType<typeof useTimelineDraft>;
  input: ScenarioInput;
  tracker: ScenarioTracker;
}>;

function ForecastNotes({
  tax,
}: Readonly<{ tax: NonNullable<Comparison["tax"]> }>) {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Cash can run out before other accessible accounts. Unfunded spending
        adds to borrowing at 7% a year with no repayments.
      </p>
      <TaxSummary tax={tax} />
      <p className="text-xs text-muted-foreground">
        Payroll estimates are already reflected in take-home pay. Partial totals
        include only months with a known breakdown.
      </p>
    </>
  );
}

function ForecastReport({
  comparison,
  editor,
  result,
  tax,
}: Readonly<{
  comparison: Comparison;
  editor: ResultsProps["editor"];
  result: NonNullable<Comparison["result"]>;
  tax: NonNullable<Comparison["tax"]>;
}>) {
  const { baseline } = comparison;
  return (
    <div className="space-y-3">
      {baseline ? (
        <ComparisonTable comparison={comparison} />
      ) : (
        <p role="alert">{comparison.referenceError}</p>
      )}
      <SavingSummary plan={result.plan} rows={result.rows} />
      {baseline && (
        <p>
          Change in final net worth{" "}
          <strong>
            {gbp(result.summary.netWorth - baseline.summary.netWorth)}
          </strong>
        </p>
      )}
      <ForecastNotes tax={tax} />
      {baseline && (
        <TimelineComparison
          baseline={baseline}
          scenario={result}
          reference={comparison.comparedTo}
          title={comparison.title}
          mix={editor.draft.riskMix}
          changeMix={(riskMix) => editor.set({ ...editor.draft, riskMix })}
        />
      )}
      <ScenarioStatement projection={result} />
    </div>
  );
}

function ScenarioDecisionReport({
  editor,
  plan,
  openProtection,
}: Readonly<{
  editor: ResultsProps["editor"];
  plan: NonNullable<Comparison["result"]>["plan"];
  openProtection: () => void;
}>) {
  const events = editor.draft.events ?? [];
  return (
    <DecisionReport
      plan={plan}
      currency={editor.draft.currency}
      protection={{ open: openProtection }}
      addReceipt={
        events.length >= 200
          ? undefined
          : (event) =>
              editor.set({ ...editor.draft, events: [...events, event] })
      }
    />
  );
}

function useCorrectionPlan(
  comparison: Comparison,
  editor: ResultsProps["editor"],
  input: ScenarioInput,
  tracker: ScenarioTracker,
) {
  const { result } = comparison;
  return useMemo(() => {
    if (result || !editor.draft.protection || editor.draft.currency !== "GBP")
      return;
    return compareHousehold(
      input,
      tracker,
      { ...editor.draft, protection: undefined, riskMix: undefined },
      editor.source,
    ).result?.plan;
  }, [editor.draft, editor.source, input, result, tracker]);
}

function Results({ comparison, editor, input, tracker }: ResultsProps) {
  const { result, tax } = comparison;
  const [protectionOpen, setProtectionOpen] = useState(!result);
  const reportPlan = useMemo(
    () => (result ? statementPayroll(result.plan) : undefined),
    [result],
  );
  const correctionPlan = useCorrectionPlan(comparison, editor, input, tracker);
  const protectionPlan = result?.plan ?? correctionPlan;
  return (
    <div className="space-y-3" aria-live="polite">
      {result && reportPlan && (
        <ScenarioDecisionReport
          editor={editor}
          plan={reportPlan}
          openProtection={() => setProtectionOpen(true)}
        />
      )}
      {result && tax ? (
        <ForecastReport
          comparison={comparison}
          editor={editor}
          result={result}
          tax={tax}
        />
      ) : (
        <p role="alert">{comparison.error}</p>
      )}
      {protectionPlan && (
        <ProtectionSection
          key="protection-results"
          editor={editor}
          input={input}
          tracker={tracker}
          plan={protectionPlan}
          open={protectionOpen}
          onOpenChange={setProtectionOpen}
        />
      )}
      {result && (
        <div className="space-y-3">
          <SavingSearch result={result} editor={editor} />
          <HouseholdAllocation
            plan={result.plan}
            allocation={editor.draft.allocation}
            change={(allocation) => editor.set({ ...editor.draft, allocation })}
          />
          <Balances result={result} />
        </div>
      )}
    </div>
  );
}

function ProtectionSection({
  editor,
  input,
  tracker,
  plan,
  open,
  onOpenChange,
}: Readonly<{
  editor: ReturnType<typeof useTimelineDraft>;
  input: ScenarioInput;
  tracker: ScenarioTracker;
  plan: NonNullable<Comparison["result"]>["plan"];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>) {
  const { draft, set } = editor;
  return (
    <details
      className="space-y-3 border-t pt-3"
      open={open}
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        Compare insurance and protection
      </summary>
      {open && (
        <ProtectionComparison
          key={draft.id}
          s={draft}
          change={(protection) => set({ ...draft, protection })}
          start={input.facts.startDate}
          people={planningMembers(tracker.household)}
          pay={tracker.employmentPayReferences}
          evidence={tracker.pensionEvidence()}
          plan={plan}
          apply={editor.copyFrom}
        />
      )}
    </details>
  );
}
function Introduction({ start }: Readonly<{ start: string }>) {
  return (
    <>
      <p>
        Set each person’s pay and first month off work, then compare your
        changes with another saved timeline or with the same plan without events
        or monthly savings. All amounts are in pounds.
      </p>
      <p className="text-xs text-muted-foreground">
        This trial uses the central forecast from {monthLabel(start)}. Pay and
        event amounts stay fixed. Mortgage instalments, planned payments and
        delayed income are already included. Add only extra income below. Saved
        timelines use the latest balances and retirement assumptions in this
        workspace. Earlier work changes still affect pay. The forecast skips
        receipts and costs through the opening month.
      </p>
    </>
  );
}

// A temporarily invalid market mix should leave the deterministic forecast
// and its mix editor available, while blocking simulation and persistence.
function useTimelineComparison(
  input: ScenarioInput,
  tracker: ScenarioTracker,
  draft: HouseholdScenario,
  source?: HouseholdScenario,
) {
  return useMemo(
    () =>
      compareHousehold(
        input,
        tracker,
        { ...draft, riskMix: undefined },
        source,
      ),
    [input, tracker, draft, source],
  );
}

function PropertyChoices({
  input,
  tracker,
  editor,
  comparison,
}: Readonly<{
  input: ScenarioInput;
  tracker: ScenarioTracker;
  editor: ReturnType<typeof useTimelineDraft>;
  comparison: Comparison;
}>) {
  const { draft, set } = editor;
  return (
    <>
      <RecordedProperties
        accounts={tracker.accountDetails}
        baseCurrency={tracker.baseCurrency}
        people={tracker.household.members}
        start={input.facts.startDate}
        changes={draft.propertyChanges}
        rows={comparison.result?.rows}
        edit={(propertyChanges) => set({ ...draft, propertyChanges })}
      />
      {draft.currency === "GBP" && (
        <RentalPlanner
          scenario={draft}
          plan={comparison.result?.plan}
          months={comparison.result?.rows.flatMap((row) => row.rental ?? [])}
          start={input.facts.startDate}
          people={tracker.household.members}
          pay={tracker.employmentPayReferences}
          change={(rental) => set({ ...draft, rental })}
        />
      )}
      <HousingAlternatives
        input={input}
        tracker={tracker}
        scenario={draft}
        buy={comparison.result}
      />
    </>
  );
}

function Editor({
  input,
  tracker,
}: Readonly<{
  input: ScenarioInput;
  tracker: ScenarioTracker;
}>) {
  const editor = useTimelineDraft(input, tracker);
  const { draft, source, set: setDraft } = editor;
  const comparison = useTimelineComparison(input, tracker, draft, source);
  return (
    <fieldset disabled={editor.busy} className="min-w-0 space-y-4 pt-3">
      <TimelineLibrary
        editor={editor}
        valid={
          !!comparison.result &&
          (!draft.riskMix || RiskMixSchema.safeParse(draft.riskMix).success)
        }
      />
      <Introduction start={input.facts.startDate} />
      <Amount
        label="Annual spending excluding scheduled mortgage payments"
        value={draft.annualSpending}
        onChange={(annualSpending) => setDraft({ ...draft, annualSpending })}
      />
      <HouseholdMembers input={input} tracker={tracker} editor={editor} />
      <ScenarioEvents
        scenario={draft}
        tracker={tracker}
        start={input.facts.startDate}
        change={(events) => setDraft({ ...draft, events })}
      />
      <PropertyChoices
        input={input}
        tracker={tracker}
        editor={editor}
        comparison={comparison}
      />
      <SavingSchedule
        input={input}
        tracker={tracker}
        s={draft}
        change={(savings) => setDraft({ ...draft, savings })}
      />
      <Button variant="outline" onClick={() => editor.open()}>
        Reset household timeline
      </Button>
      <Results
        comparison={comparison}
        editor={editor}
        input={input}
        tracker={tracker}
      />
    </fieldset>
  );
}
function Trial({ input }: Readonly<{ input: ScenarioInput }>) {
  const source = useAssetTracker(scenarioFields);
  // Older offers belong to the first household member, even in a filtered view.
  const tracker = useMemo(
    () => ({
      ...source,
      jobMoveScenarios: source.jobMoveScenarios.map((job) =>
        job.householdMemberId
          ? job
          : {
              ...job,
              householdMemberId: source.household.members[0]?.id,
            },
      ),
    }),
    [source],
  );
  const key = JSON.stringify([
    tracker.localDatasetId,
    tracker.household.id,
    tracker.household.activeScope,
  ]);
  return <Editor key={key} input={input} tracker={tracker} />;
}
export function HouseholdScenarios({
  input,
}: Readonly<{ input: ScenarioInput }>) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="space-y-3 rounded-lg border p-4 text-sm"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="cursor-pointer font-medium">
        Compare household timelines
      </summary>
      {opened && <Trial input={input} />}
    </details>
  );
}

function ComparisonTable({
  comparison,
}: Readonly<{
  comparison: Extract<
    Comparison,
    { baseline: NonNullable<Comparison["baseline"]> }
  >;
}>) {
  const { result, baseline } = comparison;
  const rows = [
    ...comparisonRows(baseline.summary, result.summary),
    ...payrollRows(comparison.referenceTax, comparison.tax),
  ];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm">
        <caption className="text-left font-medium">
          Through {monthLabel(result.plan.endDate)}
        </caption>
        <thead>
          <tr>
            <th scope="col" className="text-left">
              Measure
            </th>
            <th scope="col">{comparison.comparedTo}</th>
            <th scope="col">{comparison.title}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, before, after]) => (
            <tr key={label} className="border-t">
              <th scope="row" className="py-2 text-left font-normal">
                {label}
              </th>
              <td>{before}</td>
              <td>{after}</td>
            </tr>
          ))}
          <TimelineMilestones
            baseline={baseline.plan}
            scenario={result.plan}
            household={comparison.household}
          />
        </tbody>
      </table>
    </div>
  );
}

function HouseholdMembers({
  input,
  tracker,
  editor,
}: Readonly<{
  input: ScenarioInput;
  tracker: ScenarioTracker;
  editor: ReturnType<typeof useTimelineDraft>;
}>) {
  const { draft, set: setDraft } = editor;
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      {draft.members.map((m) => (
        <PersonFields
          key={m.memberId}
          person={m}
          input={input}
          tracker={tracker}
          update={(patch) =>
            setDraft({
              ...draft,
              members: draft.members.map((person) =>
                person === m ? { ...m, ...patch } : person,
              ),
            })
          }
        />
      ))}
    </div>
  );
}
