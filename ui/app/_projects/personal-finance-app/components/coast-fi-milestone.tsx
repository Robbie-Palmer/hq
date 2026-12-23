"use client";

import { addYears, format, parseISO } from "date-fns";
import { useMemo, useState } from "react";
import {
  calculateCoastFi,
  coastPlanAsOf,
  retirementDateFromAges,
} from "@/app/_projects/personal-finance-app/domain/coastFi";
import type { Currency } from "@/app/_projects/personal-finance-app/domain/currency";
import {
  FI_PROJECTION_MAX_YEARS,
  type PortfolioFinancialIndependence,
} from "@/app/_projects/personal-finance-app/domain/portfolioReconciliation";
import {
  formatAnnualRate,
  formatCurrency,
  todayIsoDate,
} from "@/app/_projects/personal-finance-app/lib";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Household } from "../domain/household";
import { currentCashRequirement } from "../domain/retirementDefaults";
import { CoastFiDateChart } from "./coast-fi-date-chart";
import { CoastSalary } from "./coast-fi-salary-floor";
import { usePlanningPerson } from "./profile-ages";

type CoastFiResult = NonNullable<ReturnType<typeof calculateCoastFi>>;

function CoastMetrics({
  result,
  currency,
}: Readonly<{ result: CoastFiResult; currency: Currency }>) {
  const metrics = [
    {
      label: "Starting financial assets",
      amount: result.currentAssets,
    },
    { label: "Coast FI target today", amount: result.coastTarget },
    {
      label: "Projected at retirement if you coast now",
      amount: result.projectedAtRetirement,
    },
  ];
  return (
    <dl className="grid gap-3 sm:grid-cols-3">
      {metrics.map(({ label, amount }) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {formatCurrency(amount, currency)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CoastFiResultSummary({
  result,
  currency,
  hasSavingProjection,
}: Readonly<{
  result: CoastFiResult;
  currency: Currency;
  hasSavingProjection: boolean;
}>) {
  const money = (amount: number) => formatCurrency(amount, currency);
  const progress = Math.min(
    Math.max(result.currentAssets / result.coastTarget, 0),
    1,
  );
  return (
    <div className="space-y-3">
      <div aria-live="polite">
        <p className="text-lg font-semibold">
          {result.reached
            ? "Estimated to meet this Coast FI target"
            : `Estimated coast date: ${coastDateLabel(result, hasSavingProjection)}`}
        </p>
        {!result.reached && (
          <p className="text-sm text-muted-foreground">
            {money(result.shortfall)} more needed to start coasting today.
          </p>
        )}
      </div>
      <progress
        value={progress}
        max={1}
        aria-label="Coast FI progress"
        className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
      />
      <CoastMetrics result={result} currency={currency} />
      {result.commitmentReserve > 0 && (
        <p className="text-xs text-muted-foreground">
          The Coast FI target includes {money(result.commitmentReserve)} set
          aside for unpaid one-off costs, allowing for growth until each due
          date.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Retirement target {money(result.retirementTarget)} in today&apos;s money
        {result.retirementMortgageReserve > 0 &&
          `, including ${money(result.retirementMortgageReserve)} for mortgage payments still due`}
        .
      </p>
    </div>
  );
}

function coastDateLabel(
  result: CoastFiResult,
  hasSavingProjection: boolean,
): string {
  if (result.reached) return "Already there";
  if (result.projectedCoastDate) return readableDate(result.projectedCoastDate);
  return hasSavingProjection
    ? "No coast date before retirement"
    : "Needs savings history";
}

function readableDate(date: string): string {
  return format(parseISO(date), "MMM yyyy");
}

function CoastFiAgeFields({
  currentAge,
  retirementAge,
  setCurrentAge,
  setRetirementAge,
}: Readonly<{
  currentAge: string;
  retirementAge: string;
  setCurrentAge: (age: string) => void;
  setRetirementAge: (age: string) => void;
}>) {
  return (
    <div className="flex flex-wrap gap-3">
      <label htmlFor="coast-fi-current-age" className="space-y-1 text-sm">
        <span className="block">Current age</span>
        <Input
          id="coast-fi-current-age"
          type="number"
          inputMode="numeric"
          min="0"
          max="120"
          step="1"
          className="w-28"
          value={currentAge}
          onChange={(event) => setCurrentAge(event.target.value)}
        />
      </label>
      <label htmlFor="coast-fi-retirement-age" className="space-y-1 text-sm">
        <span className="block">Retirement age</span>
        <Input
          id="coast-fi-retirement-age"
          type="number"
          inputMode="numeric"
          min={currentAge || 0}
          max="120"
          step="1"
          className="w-28"
          value={retirementAge}
          onChange={(event) => setRetirementAge(event.target.value)}
        />
      </label>
    </div>
  );
}

function withinRetirementRange(
  date: string,
  min?: string,
  max?: string,
): boolean {
  return date === "" || ((!min || date >= min) && (!max || date <= max));
}

function savedRetirementDate(
  plannedDate: string | undefined,
  dateAllowed: (date: string) => boolean,
): string {
  return plannedDate && dateAllowed(plannedDate) ? plannedDate : "";
}

type RecordedPlan = {
  finance: PortfolioFinancialIndependence;
  valuationDate: string;
};
function CoastHistory({
  reached,
  recorded,
  retirementDate,
  today,
}: Readonly<{
  reached: boolean;
  recorded?: RecordedPlan;
  retirementDate: string;
  today?: string;
}>) {
  if (!reached || !recorded || !today) return null;
  const prior = calculateCoastFi(
    recorded.finance,
    recorded.valuationDate,
    retirementDate,
  );
  if (prior?.reached)
    return (
      <p className="text-sm">
        For retirement in {readableDate(retirementDate)}, you already met this
        target at the {readableDate(recorded.valuationDate)} valuation. Your
        first crossing is unknown.
      </p>
    );
  if (prior?.projectedCoastDate && prior.projectedCoastDate <= today)
    return (
      <p className="text-sm">
        Estimated crossing in {readableDate(prior.projectedCoastDate)} for
        retirement in {readableDate(retirementDate)}. Confirm with updated
        balances.
      </p>
    );
  return null;
}

function retirementLimit(date?: string) {
  return date
    ? format(addYears(parseISO(date), FI_PROJECTION_MAX_YEARS), "yyyy-MM-dd")
    : undefined;
}
type CoastTargetProps = Readonly<{
  dateOverride?: string;
  setDateOverride: (date: string) => void;
  profileAge: string;
  birthMonth?: string;
  recorded?: RecordedPlan;
  finance: PortfolioFinancialIndependence;
  valuationDate?: string;
  plannedRetirementDate?: string;
  currency: Currency;
}>;

function useCoastDate({
  profileAge,
  birthMonth,
  valuationDate,
  plannedRetirementDate,
  dateOverride,
  setDateOverride,
}: CoastTargetProps) {
  const [byAge, setByAge] = useState(false);
  const [currentAgeOverride, setCurrentAgeOverride] = useState<string>();
  const currentAge = currentAgeOverride ?? profileAge;
  const [retirementAge, setRetirementAge] = useState("");
  const latestRetirementDate = retirementLimit(valuationDate);
  const dateAllowed = (date: string) =>
    withinRetirementRange(date, valuationDate, latestRetirementDate);
  const savedDate = savedRetirementDate(plannedRetirementDate, dateAllowed);
  const savedBirthMonth =
    currentAgeOverride === undefined ? birthMonth : undefined;
  const ageDate = byAge
    ? retirementDateFromAges(
        todayIsoDate(),
        currentAge,
        retirementAge,
        savedBirthMonth,
      )
    : null;
  const retirementDate = byAge ? (ageDate ?? "") : (dateOverride ?? savedDate);
  const dateOutOfRange = !dateAllowed(retirementDate);

  return {
    byAge,
    setByAge,
    retirementDate,
    setDateOverride,
    latestRetirementDate,
    currentAge,
    retirementAge,
    setCurrentAge: setCurrentAgeOverride,
    setRetirementAge,
    ageDate,
    dateOutOfRange,
    valuationDate,
  };
}
function CoastTargetMode({
  byAge,
  setByAge,
}: Readonly<Pick<ReturnType<typeof useCoastDate>, "byAge" | "setByAge">>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="mr-2 text-sm font-medium">Your retirement target</h4>
      <Button
        size="sm"
        type="button"
        variant={byAge ? "outline" : "secondary"}
        aria-pressed={!byAge}
        onClick={() => setByAge(false)}
      >
        By date
      </Button>
      <Button
        size="sm"
        type="button"
        variant={byAge ? "secondary" : "outline"}
        aria-pressed={byAge}
        onClick={() => setByAge(true)}
      >
        By age
      </Button>
    </div>
  );
}

function CoastTargetInput({
  byAge,
  setByAge,
  retirementDate,
  setDateOverride,
  latestRetirementDate,
  currentAge,
  retirementAge,
  setCurrentAge,
  setRetirementAge,
  valuationDate,
}: Readonly<ReturnType<typeof useCoastDate>>) {
  return (
    <>
      <CoastTargetMode byAge={byAge} setByAge={setByAge} />{" "}
      {byAge ? (
        <CoastFiAgeFields
          currentAge={currentAge}
          retirementAge={retirementAge}
          setCurrentAge={setCurrentAge}
          setRetirementAge={setRetirementAge}
        />
      ) : (
        <label
          htmlFor="coast-fi-retirement-date"
          className="block w-fit space-y-1 text-sm"
        >
          <span className="block">Target retirement date</span>
          <Input
            type="date"
            id="coast-fi-retirement-date"
            value={retirementDate}
            min={valuationDate}
            max={latestRetirementDate}
            onChange={(event) => setDateOverride(event.target.value)}
          />
        </label>
      )}
    </>
  );
}

function CoastFiTarget(props: CoastTargetProps) {
  const { recorded, finance, valuationDate, currency } = props;
  const state = useCoastDate(props);
  const {
    byAge,
    retirementDate,
    dateOutOfRange,
    currentAge,
    retirementAge,
    ageDate,
  } = state;
  const result =
    valuationDate && !dateOutOfRange
      ? calculateCoastFi(finance, valuationDate, retirementDate)
      : null;
  const showAgeDate = ageDate != null && !dateOutOfRange;
  return (
    <div className="space-y-3 border-t pt-3">
      <CoastTargetInput {...state} />
      {showAgeDate && (
        <p className="text-sm text-muted-foreground">
          Approximate retirement date {readableDate(ageDate)}.
        </p>
      )}
      {result ? (
        <>
          <CoastHistory
            reached={result.reached}
            recorded={recorded}
            retirementDate={retirementDate}
            today={valuationDate}
          />
          <CoastFiResultSummary
            result={result}
            currency={currency}
            hasSavingProjection={finance.projection.length > 0}
          />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {coastFiEmptyMessage(
            retirementDate,
            dateOutOfRange,
            byAge,
            !!currentAge && !!retirementAge,
          )}
        </p>
      )}
    </div>
  );
}

function CoastSchedule({
  plan,
  valuationDate,
  today,
  recorded,
  birthMonth,
}: Readonly<{
  plan: NonNullable<ReturnType<typeof coastPlanAsOf>>;
  valuationDate: string;
  today: string;
  recorded?: RecordedPlan;
  birthMonth?: string;
}>) {
  return (
    <>
      {valuationDate < today && (
        <p className="text-xs text-muted-foreground">
          Last recorded balances {format(parseISO(valuationDate), "d MMM yyyy")}
          .
          {plan.balanceDate > valuationDate
            ? ` Estimated through ${format(parseISO(plan.balanceDate), "d MMM yyyy")} using projected saving and growth.`
            : " Balances carried forward."}{" "}
          Update balances to confirm where you stand.
        </p>
      )}
      <CoastFiDateChart
        birthMonth={birthMonth}
        finance={plan.finance}
        valuationDate={plan.start}
        recorded={recorded}
      />
    </>
  );
}

function CoastAssumptions({
  finance,
  currency,
}: Readonly<{ finance: PortfolioFinancialIndependence; currency: Currency }>) {
  const annualSpending = currentCashRequirement(finance);
  return (
    <>
      {" "}
      <CoastSalary
        annual={annualSpending}
        currency={currency}
        hasMortgage={finance.mortgageCashFlow != null}
      />
      <a
        href="/assettracker/decisions?tab=jobs#job-move-heading"
        className="w-fit text-sm underline underline-offset-4"
      >
        Compare job offers and part-time work
      </a>
      {finance.expectedRealReturn != null && (
        <p className="text-xs text-muted-foreground">
          {formatAnnualRate(finance.expectedRealReturn)}/yr after inflation.
          While coasting, earnings cover regular spending and the portfolio
          covers scheduled one-off payments.{" "}
          <a href="#retirement-stress" className="underline">
            Check pension access and investment risk
          </a>
          .
        </p>
      )}
    </>
  );
}

export function CoastFiMilestone({
  household,
  finance,
  valuationDate,
  plannedRetirementDate,
  currency,
}: Readonly<{
  finance: PortfolioFinancialIndependence;
  valuationDate?: string;
  plannedRetirementDate?: string;
  currency: Currency;
  household?: Household;
}>) {
  const { person, picker, age } = usePlanningPerson(household);
  const [dateOverride, setDateOverride] = useState<string>();
  const recorded = useMemo(
    () => (valuationDate ? { finance, valuationDate } : undefined),
    [finance, valuationDate],
  );
  const today = todayIsoDate();
  const plan = useMemo(
    () => (valuationDate ? coastPlanAsOf(finance, valuationDate, today) : null),
    [finance, valuationDate, today],
  );

  return (
    <section
      className="min-w-0 space-y-4 rounded-md border p-4"
      aria-labelledby="coast-fi-title"
    >
      <h3 id="coast-fi-title" className="font-medium">
        Coast FI
      </h3>
      {picker}
      {plan && valuationDate && (
        <CoastSchedule
          {...{ plan, valuationDate, today, recorded }}
          birthMonth={person?.birthMonth}
        />
      )}
      <CoastFiTarget
        key={person?.id}
        dateOverride={dateOverride}
        setDateOverride={setDateOverride}
        profileAge={age}
        birthMonth={person?.birthMonth}
        finance={plan?.finance ?? finance}
        valuationDate={plan?.start}
        recorded={recorded}
        plannedRetirementDate={plannedRetirementDate}
        currency={currency}
      />

      <CoastAssumptions finance={finance} currency={currency} />
    </section>
  );
}

function coastFiEmptyMessage(
  retirementDate: string,
  dateOutOfRange: boolean,
  byAge: boolean,
  agesEntered: boolean,
): string {
  if (dateOutOfRange)
    return "Choose a retirement date from today through the next 100 years.";
  if (!retirementDate && byAge)
    return agesEntered
      ? "Enter whole ages with retirement age at least your current age."
      : "Enter your current age and the age you want to retire.";
  if (!retirementDate) return "Choose a retirement date for a breakdown.";
  return "Add account balances and a spending baseline or income history to calculate Coast FI.";
}
