"use client";

import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { useState } from "react";
import type { AdoptedDecisionForecastRecord } from "../domain/decisionRecord";
import {
  cashReview,
  forecastHistory,
  orderedForecasts,
  reviewAccuracy,
} from "../domain/forecastHistory";
import { formatCurrency, formatCurrencyAxisTick, todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";

function FiResult({
  forecast,
}: Readonly<{ forecast: AdoptedDecisionForecastRecord }>) {
  const fi = forecast.fiProjection;
  if (!fi) return "FI date not recorded";
  if (fi.target == null) return "No FI target";
  const currency = forecast.balanceCheckpoints[0]?.accounts[0]?.currency;
  return (
    <>
      {currency && formatCurrency(fi.target, currency)} ·{" "}
      {fi.expectedDate ?? `Not reached by ${fi.through}`}
    </>
  );
}

function ReviewList({
  ordered,
  start,
  end,
}: Readonly<{
  ordered: AdoptedDecisionForecastRecord[];
  start: number;
  end: number;
}>) {
  const visible = ordered.slice(start, end + 1);
  return (
    <ul className="divide-y text-sm">
      {visible.map((f, i) => {
        const previous = ordered[start + i - 1];
        const changed =
          previous && previous.calculationVersion !== f.calculationVersion;
        return (
          <li key={f.id} className="flex flex-wrap justify-between gap-2 py-2">
            <span>
              {f.adoptedAt.slice(0, 10)} · {f.title}{" "}
              <span className="text-muted-foreground">
                · {changed ? "Model changed to " : ""}
                {f.calculationVersion}
              </span>
            </span>
            <span className="font-medium">
              <FiResult forecast={f} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
function FiHistory({
  forecasts,
}: Readonly<{ forecasts: AdoptedDecisionForecastRecord[] }>) {
  const [range, setRange] = useState<[number, number] | null>(null);
  const ordered = orderedForecasts(forecasts);
  const dates = ordered.map((f) => f.adoptedAt.slice(0, 10));
  const [start, end] = planningDateWindow(ordered.length, range);
  const visible = ordered.slice(start, end + 1);
  const reached = visible
    .flatMap((f) =>
      f.fiProjection?.expectedDate ? [f.fiProjection.expectedDate] : [],
    )
    .sort((a, b) => a.localeCompare(b));
  const origin = reached[0] ? parseISO(reached[0]) : null;
  const absoluteDate = (days: number) =>
    origin ? format(addDays(origin, days), "MMM yy") : "";
  return (
    <section className="space-y-3 border-t pt-4">
      <h3 className="font-medium">Household FI date at each review</h3>
      {origin && (
        <PlanningSeriesChart
          data={visible.map((f) => ({
            time: parseISO(f.adoptedAt).getTime(),
            fi: f.fiProjection?.expectedDate
              ? differenceInCalendarDays(
                  parseISO(f.fiProjection.expectedDate),
                  origin,
                )
              : undefined,
          }))}
          series={[
            {
              id: "fi",
              label: "Projected FI",
              color: "var(--chart-1)",
              dot: true,
            },
          ]}
          label="Projected FI date by forecast adoption date"
          timeLabel={(v) => format(new Date(v), "d MMM yy")}
          formatValue={absoluteDate}
          formatTooltipValue={(v) => format(addDays(origin, v), "d MMM yyyy")}
        />
      )}
      <PlanningDateRange
        name="FI reviews"
        dates={dates}
        range={[start, end]}
        onChange={setRange}
      />

      <ReviewList ordered={ordered} start={start} end={end} />
    </section>
  );
}
function BalancePlot({
  history,
}: Readonly<{
  history: History;
}>) {
  const [range, setRange] = useState<[number, number] | null>(null);
  const [start, end] = planningDateWindow(history.data.length, range);
  const lines = [
    {
      id: "observed",
      label: "Observed",
      color: "var(--foreground)",
      dot: true,
    },
    ...history.lines.map((line, i) => ({
      id: line.id,
      label: `${line.adopted} · ${line.title} · ${line.version}`,
      color: planningSeriesColor(i),
      dot: true,
    })),
  ];
  return (
    <>
      <div className="flex flex-wrap gap-3 text-xs">
        {lines.map((s) => (
          <span className="inline-flex items-center gap-1" key={s.id}>
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: s.color }}
            />
            {s.label}
          </span>
        ))}
      </div>
      <PlanningSeriesChart
        data={history.data.slice(start, end + 1).map(({ date, values }) => ({
          time: parseISO(date).getTime(),
          ...values,
        }))}
        series={lines}
        label="Saved forecasts and dated account balances"
        timeLabel={(t) => format(new Date(t), "d MMM yy")}
        formatValue={(v) => formatCurrencyAxisTick(v, history.currency)}
        formatTooltipValue={(v) => formatCurrency(v, history.currency)}
      />
      <PlanningDateRange
        name="Forecast history"
        dates={history.data.map((p) => p.date)}
        range={[start, end]}
        onChange={setRange}
      />
      <p className="text-xs text-muted-foreground">
        {history.missing} past checkpoints without a same-day balance. Later
        observations appear on their recorded date. Only forecasts in{" "}
        {history.currency} are compared.
      </p>
    </>
  );
}
type History = NonNullable<ReturnType<typeof forecastHistory>>;
type Suggestion = NonNullable<ReturnType<typeof cashReview>["suggestion"]>;

function CashPreview({
  next,
  preview,
  money,
}: Readonly<{
  next: string;
  preview: NonNullable<Suggestion["preview"]>;
  money(value: number): string;
}>) {
  return (
    <div>
      <p className="font-medium">
        Balance on {format(parseISO(next), "d MMM yyyy")}
      </p>
      <dl className="mt-1 grid gap-2 tabular-nums sm:grid-cols-3">
        <div>
          <dt>Original forecast</dt>
          <dd>{money(preview.expected)}</dd>
        </div>
        <div>
          <dt>From last balance</dt>
          <dd>{money(preview.rebased)}</dd>
        </div>
        <div>
          <dt>If the trend continues</dt>
          <dd className="font-semibold">{money(preview.adjusted)}</dd>
        </div>
      </dl>
    </div>
  );
}

function CashAdjustment({
  history,
  review,
}: Readonly<{
  history: History;
  review: ReturnType<typeof cashReview>;
}>) {
  const { next, suggestion } = review;
  if (!suggestion)
    return next ? (
      <p className="text-sm">
        Record this balance on{" "}
        <strong>{format(parseISO(next), "d MMM yyyy")}</strong> for the next
        comparison.
      </p>
    ) : null;
  const { monthly, from, through, preview } = suggestion;
  const money = (v: number) => formatCurrency(v, history.currency);
  return (
    <aside
      aria-label="Cash forecast adjustment"
      className="space-y-2 rounded-md border-l-4 border-primary bg-muted/40 p-3 text-sm"
    >
      <h3 className="font-semibold">
        Test {money(Math.abs(monthly))} {monthly < 0 ? "less" : "more"} cash
        each month
      </h3>
      <p>
        From {format(parseISO(from), "d MMM yyyy")} to{" "}
        {format(parseISO(through), "d MMM yyyy")}, cash changed by{" "}
        {money(Math.abs(monthly))}/month {monthly < 0 ? "less" : "more"} than
        planned after recorded movements. This is the median of three intervals
        in the same forecast.
      </p>
      {preview && next && (
        <CashPreview next={next} preview={preview} money={money} />
      )}
      <p className="text-xs text-muted-foreground">
        Check missing transfers and pay dates before changing income or spending
        in Forecast inputs. This estimate is for this account only. Your plan is
        unchanged.
      </p>
    </aside>
  );
}

function ForecastAccuracy({
  history,
  hasSuggestion,
}: Readonly<{ history: History; hasSuggestion: boolean }>) {
  const accuracy = reviewAccuracy(history.data, history.lines);
  if (!accuracy.count) return null;
  const direction = accuracy.mean < 0 ? "below" : "above";
  return (
    <div className="rounded-md bg-muted/50 p-3 text-sm">
      <h3 className="font-medium">How close were your forecasts?</h3>
      <p>
        Across {accuracy.count} same-day checks, the average difference was{" "}
        {formatCurrency(Math.abs(accuracy.mean), history.currency)}
        {Math.abs(accuracy.mean) >= 0.005 && ` ${direction} forecast`}.{" "}
        {accuracy.below} below, {accuracy.above} above. Each date uses the last
        plan adopted beforehand.
      </p>
      {accuracy.count >= 3 &&
        !hasSuggestion &&
        Math.max(accuracy.above, accuracy.below) === accuracy.count && (
          <p>
            Every check was {accuracy.below ? "below" : "above"} plan. Review
            transfers, spending and growth assumptions before adjusting your
            forecast.
          </p>
        )}
    </div>
  );
}

function forecastAccounts(forecasts: readonly AdoptedDecisionForecastRecord[]) {
  return new Map(
    forecasts.flatMap((f) =>
      f.balanceCheckpoints.flatMap((c) =>
        c.accounts.map((a) => [a.accountId, a.accountName] as const),
      ),
    ),
  );
}

export function ForecastHistory({
  forecasts,
}: Readonly<{ forecasts: AdoptedDecisionForecastRecord[] }>) {
  const { reconcileAdoptedForecast, financialIndependence } = useAssetTracker(
    ({ reconcileAdoptedForecast, financialIndependence }) => ({
      reconcileAdoptedForecast,
      financialIndependence,
    }),
  );
  const [selected, setSelected] = useState("");
  const accounts = forecastAccounts(forecasts);
  const account = accounts.has(selected)
    ? selected
    : accounts.keys().next().value;
  if (!account) return null;
  const today = todayIsoDate();
  const history = forecastHistory(
    forecasts,
    account,
    reconcileAdoptedForecast,
    today,
  );
  if (!history) return null;
  const review = cashReview(history.review, today);
  const fi = financialIndependence?.projectedFiDate;
  return (
    <section className="space-y-3 rounded-xl border p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Forecast history</h2>
        <select
          aria-label="Forecast account"
          className="h-9 max-w-full rounded-md border bg-background px-2 text-sm"
          value={account}
          onChange={(event) => {
            setSelected(event.target.value);
          }}
        >
          {Array.from(accounts, ([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>

      <BalancePlot key={account} history={history} />
      <CashAdjustment history={history} review={review} />
      <ForecastAccuracy history={history} hasSuggestion={!!review.suggestion} />
      <p className="text-sm">
        Current household FI projection ·{" "}
        {fi ? format(parseISO(fi), "MMM yyyy") : "No date in this projection"}.{" "}
      </p>
      <FiHistory forecasts={forecasts} />
    </section>
  );
}
