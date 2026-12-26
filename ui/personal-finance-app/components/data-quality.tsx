"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import { differenceInCalendarMonths, format, parseISO } from "date-fns";
import Link from "next/link";
import { useMemo, useState } from "react";
import { type ForecastReview, rankCorrections } from "../domain/dataQuality";
import { FI_PROJECTION_MAX_YEARS } from "../domain/portfolioReconciliation";
import { formatCurrency } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const selectReview = selectAssetTrackerFields(
  "forecastReview",
  "financialIndependence",
  "baseCurrency",
  "valuationDate",
);
type Props = Readonly<{ review: ForecastReview; money: (n: number) => string }>;
type ImpactProps = Props & Readonly<{ date: string | null }>;
const month = (date: string) => format(parseISO(date), "MMM yyyy");
const dateLabel = (date: string | null) =>
  date ? month(date) : `Beyond ${FI_PROJECTION_MAX_YEARS} years`;
function movement(from: string | null, to: string | null) {
  if (!from || !to) return null;
  const months = differenceInCalendarMonths(parseISO(to), parseISO(from));
  if (!months) return "Same month";
  return [
    Math.abs(months),
    Math.abs(months) === 1 ? "month" : "months",
    months > 0 ? "later" : "earlier",
  ].join(" ");
}
function TestValue({
  label,
  values,
  value,
  onChange,
  display,
}: Readonly<{
  label: string;
  values: number[];
  value: number;
  onChange: (v: number) => void;
  display: (v: number) => string;
}>) {
  return (
    <label className="grid gap-1 text-xs text-muted-foreground">
      {label}
      <select
        className="h-10 rounded-md border bg-background px-2 text-sm text-foreground"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {values.map((v) => (
          <option key={v} value={v}>
            {v > 0 ? "+" : ""}
            {display(v)}
          </option>
        ))}
      </select>
    </label>
  );
}

function chosenBalance(rows: ReturnType<typeof rankCorrections>, key: string) {
  const balances = rows.filter((r) => r.change.kind === "balance");
  return balances.find((r) => r.key === key) ?? balances[0];
}
function validMonthlyAmount(change: number, spending: number | null) {
  return change * 12 + (spending ?? 0) > 0 ? change : 100;
}

type ReviewRow = ReturnType<typeof rankCorrections>[number];
function ImpactResult({
  review,
  money,
  selected,
  date,
}: ImpactProps & Readonly<{ selected?: ReviewRow }>) {
  const result = useMemo(
    () => (selected ? review.project(selected.change) : null),
    [selected, review],
  );
  return (
    <>
      {selected && review.canCompare ? (
        <div aria-live="polite" className="rounded-md bg-muted/60 p-4">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
            <span>Current estimate · {dateLabel(date)}</span>
            <span aria-hidden="true">→</span>
            <strong className="text-lg">
              {result ? dateLabel(result.date) : "Projection unavailable"}
            </strong>
            {result && <span>{movement(date, result.date)}</span>}
          </div>
          <div className="mt-1 flex flex-wrap justify-between gap-2">
            <span>
              {selected.title} ·{" "}
              {selected.change.kind === "balance"
                ? money(selected.change.amount)
                : `${money((review.spending ?? 0) / 12 + selected.change.monthly)}/mo excluding mortgage`}
            </span>
            <Link className="underline underline-offset-4" href={selected.href}>
              Review{" "}
              {selected.change.kind === "balance" ? "account" : "spending"}
            </Link>
          </div>
        </div>
      ) : (
        <p className="rounded-md border p-3">
          Check missing balances below, then review spending and savings in FI
          planning to enable date comparisons.{" "}
          <Link className="underline" href="/assettracker/planning#fi-results">
            Check FI inputs
          </Link>
        </p>
      )}
    </>
  );
}
function ImpactRanking({
  rows,
  selected,
  money,
  choose,
}: Readonly<{
  rows: ReviewRow[];
  selected?: ReviewRow;
  money: Props["money"];
  choose: (id: string) => void;
}>) {
  const largest = Math.max(0.01, Math.abs(rows[0]?.gap ?? 0));
  return (
    <>
      <div className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span>Choose a correction</span>
        <span>Change in gap to FI</span>
      </div>
      <div className="space-y-1">
        {rows.map((row) => (
          <button
            type="button"
            key={row.key}
            aria-pressed={row === selected}
            onClick={() => choose(row.key)}
            className="grid w-full gap-1.5 rounded-md border border-transparent p-2 text-left hover:bg-muted aria-pressed:border-foreground/40"
          >
            <span className="flex justify-between gap-2 font-medium">
              <span className="break-words">{row.title}</span>
              <span className="shrink-0 tabular-nums">
                {row.gap > 0 ? "+" : ""}
                {money(row.gap)}
              </span>
            </span>
            <span
              aria-hidden="true"
              className="h-1 overflow-hidden rounded bg-muted"
            >
              <span
                className={
                  row.gap > 0
                    ? "block h-full bg-amber-500"
                    : "block h-full bg-teal-500"
                }
                style={{
                  width: `${(Math.abs(row.gap) * 100) / largest}%`,
                }}
              />
            </span>
            <span className="text-xs text-muted-foreground">{row.detail}</span>
          </button>
        ))}
      </div>
    </>
  );
}
function ImpactControls({
  balance,
  spending,
  percent,
  monthly,
  money,
  changeMonthly,
  changePercent,
}: Readonly<{
  balance?: ReviewRow;
  spending: number | null;
  percent: number;
  monthly: number;
  money: Props["money"];
  changePercent: (n: number) => void;
  changeMonthly: (n: number) => void;
}>) {
  return (
    <div className="flex flex-wrap gap-3">
      {balance && (
        <TestValue
          label="Older balances"
          values={[-25, -10, -5, 5, 10, 25]}
          value={percent}
          onChange={changePercent}
          display={(v) => `${v}%`}
        />
      )}
      {spending != null && (
        <TestValue
          label="Monthly spending change"
          values={[-500, -250, -100, -50, 50, 100, 250, 500].filter(
            (v) => v * 12 + (spending ?? 0) > 0,
          )}
          value={monthly}
          onChange={changeMonthly}
          display={money}
        />
      )}
    </div>
  );
}
function Impact({ review, money, date }: ImpactProps) {
  const [percent, setPercent] = useState(-10);
  const [trial, setTrial] = useState(100);
  const monthly = validMonthlyAmount(trial, review.spending);
  const [key, setKey] = useState("");
  const rows = useMemo(
    () => rankCorrections(review, percent, monthly),
    [review, percent, monthly],
  );
  const selected = rows.find((row) => row.key === key) ?? rows[0];
  const balance = chosenBalance(rows, key);
  return (
    <Card className="min-w-0">
      <ImpactHeading />
      <CardContent className="space-y-4 text-sm">
        <ImpactControls
          money={money}
          balance={balance}
          spending={review.spending}
          percent={percent}
          monthly={monthly}
          changePercent={(value) => {
            if (balance) setKey(balance.key);
            setPercent(value);
          }}
          changeMonthly={(value) => {
            setKey("budget");
            setTrial(value);
          }}
        />
        <ImpactResult
          selected={selected}
          review={review}
          money={money}
          date={date}
        />
        {rows.length > 0 && (
          <>
            <ImpactRanking
              rows={rows}
              selected={selected}
              money={money}
              choose={setKey}
            />
            <p className="text-xs text-muted-foreground">
              A positive change means more capital needed. Spending changes the
              target at your {(review.rate * 100).toFixed(2)}% withdrawal rate
              and changes future savings. Balance corrections change the opening
              balances and their projected returns. Each row tests one change.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Records({ review, money }: Props) {
  const balances = review.balances.toSorted(
    (a, b) => Math.abs(b.value ?? Infinity) - Math.abs(a.value ?? Infinity),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Balances to check</CardTitle>
        <CardDescription>
          Missing values and balances older than 90 days, or one year for
          property. Values use the reporting currency. The FI comparison above
          includes only accounts that count towards the target.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y text-sm">
        {!balances.length && <p>No missing or overdue balances.</p>}
        {balances.map((row) => (
          <Link
            key={row.id}
            href={`/assettracker/accounts?account=${encodeURIComponent(row.id)}`}
            className="flex flex-wrap items-center justify-between gap-2 py-3 hover:underline"
          >
            <span>
              <span className="font-medium">{row.name}</span>{" "}
              {row.owner && (
                <span className="text-muted-foreground">· {row.owner}</span>
              )}
              <span className="block text-xs text-muted-foreground">
                {row.date ?? "No valuation date"}{" "}
                {row.days != null && row.days < 0 ? "· Future date" : ""}{" "}
                {row.issues.map((kind) => kind.replaceAll("_", " ")).join(", ")}
              </span>
            </span>
            <span className="tabular-nums">
              {row.value == null ? "Value unavailable" : money(row.value)} →
            </span>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}

function PersonCoverage({
  person,
}: Readonly<{
  person: ForecastReview["people"][number];
}>) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap justify-between gap-1">
        <strong>
          {person.name} · {12 - person.missing.length}/12
        </strong>
        <span>
          {person.last ? `Last entry ${person.last}` : "No income recorded"}
        </span>
      </div>
      {person.missing.length > 0 && (
        <p className="text-xs text-muted-foreground">
          No entry · {person.missing.map(month).join(", ")}
        </p>
      )}
      <div className="flex flex-wrap gap-x-4 text-xs underline">
        {person.birthMonthMissing && (
          <Link href="/assettracker/settings#profile-ages">
            Add birth month for age projections
          </Link>
        )}
        {person.pensionMissing && (
          <Link href="/assettracker/settings#state-pensions">
            Review State Pension assumptions
          </Link>
        )}
      </div>
    </div>
  );
}
function Coverage({
  review,
  manual,
}: Readonly<{
  review: ForecastReview;
  manual: boolean;
}>) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Income history</CardTitle>
        <CardDescription>
          Months with recorded income in the last 12 complete months. Gaps can
          be intentional.{" "}
          {manual
            ? "Your saved spending baseline overrides historical spending."
            : "Missing pay or valuations can distort spending inferred from balances."}{" "}
          Test the combined monthly difference once, even if several people have
          gaps.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {review.people.map((person) => (
          <PersonCoverage person={person} key={person.id} />
        ))}
        <Link className="inline-block underline" href="/assettracker/imports">
          Import balances and income
        </Link>
      </CardContent>
    </Card>
  );
}

export function DataQuality() {
  const {
    forecastReview: buildReview,
    financialIndependence: fi,
    baseCurrency,
    valuationDate,
  } = useAssetTracker(selectReview);
  const review = useMemo(buildReview, [buildReview]);
  const money = (amount: number) => formatCurrency(amount, baseCurrency);
  return (
    <div className="min-w-0 space-y-4">
      <p className="text-sm text-muted-foreground">
        Checked {review.today} ·{" "}
        {valuationDate
          ? `FI projection starts ${valuationDate}`
          : "No portfolio valuation"}
      </p>
      <Impact review={review} money={money} date={fi.projectedFiDate} />
      <Coverage review={review} manual={fi.spendingBasis.kind === "manual"} />
      <Records review={review} money={money} />
      {review.periods.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Unusual cash flows</CardTitle>
            <CardDescription>
              Check for missing transfers or refunds before treating these as
              spending. Amounts already recorded are unchanged.
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y text-sm">
            {review.periods.map((p) => (
              <Link
                className="flex flex-wrap justify-between gap-2 py-3 hover:underline"
                key={p.end}
                href={`/assettracker/cash-flow?period=${p.end}#spending`}
              >
                <span>{p.end}</span>
                <span>
                  {p.spending < 0 && `Spending ${money(p.spending)} `}
                  {p.funding !== 0 &&
                    `Unmatched property funding ${money(p.funding)}`}{" "}
                  →
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ImpactHeading() {
  return (
    <CardHeader>
      <CardTitle>What could move your FI date?</CardTitle>
      <CardDescription>
        Test one correction at a time. These examples leave your records
        unchanged. The FI date is the first month your projected financial
        assets reach the target and stay above it through the forecast. This
        estimate does not check pension access.
      </CardDescription>
    </CardHeader>
  );
}
