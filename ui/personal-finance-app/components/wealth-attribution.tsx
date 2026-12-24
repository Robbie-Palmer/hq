"use client";

import { format, parseISO } from "date-fns";
import { sumAmounts } from "finance-money";
import { useMemo, useState } from "react";
import type { Currency } from "../domain/currency";
import type { PortfolioReconciliationPeriod } from "../domain/portfolioReconciliation";
import { purchasingPower, wealthBridge } from "../domain/wealthAttribution";
import { formatAccountCurrency, formatCurrencyAxisTick } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import {
  type CalendarRange,
  PlanningDateRange,
  selectedDates,
  visibleWindow,
} from "./planning-date-range";
import { PlanningSeriesChart } from "./planning-series-chart";

const select = selectAssetTrackerFields(
  "financialIndependence",
  "investmentPerformance",
  "baseCurrency",
  "netWorthData",
);
const lines = [
  { id: "income", label: "Income", color: "var(--chart-1)" },
  { id: "spending", label: "Spending", color: "var(--chart-2)" },
  { id: "saved", label: "Saved", color: "var(--chart-3)" },
  { id: "change", label: "Valuation change", color: "var(--chart-4)" },
] as const;

const day = (date: string) => format(parseISO(date), "d MMM yyyy");
type Bridge = NonNullable<ReturnType<typeof wealthBridge>>;
type TrendPoint = ReturnType<typeof purchasingPower>["points"][number];
type TrendProps = Readonly<{
  selected: readonly PortfolioReconciliationPeriod[];
  currency: Currency;
}>;
type TrendPointProps = Readonly<{
  points: readonly TrendPoint[];
  currency: Currency;
}>;

function Waterfall({
  result,
  currency,
}: Readonly<{
  result: Bridge;
  currency: Currency;
}>) {
  const ends = result.rows.map((row) => row.to);
  const minimum = Math.min(0, ...ends);
  const width = Math.max(1, Math.max(...ends, 0) - minimum);
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-sm tabular-nums sm:grid-cols-[13rem_minmax(0,1fr)_auto]">
      {result.rows.map(({ label, from, to, amount }, i) => {
        const total = i === 0 || i === result.rows.length - 1;
        return (
          <div
            key={label}
            className="col-span-full grid grid-cols-subgrid items-center"
          >
            <dt>{label}</dt>
            <dd className="contents">
              <span
                aria-hidden
                className="relative col-span-full row-start-2 h-3 bg-muted/40 sm:col-span-1 sm:row-auto"
              >
                {amount !== 0 && (
                  <span
                    className="absolute inset-y-0 min-w-px"
                    style={{
                      left: `${((Math.min(from, to) - minimum) * 100) / width}%`,
                      width: `${(Math.abs(amount) * 100) / width}%`,
                      backgroundColor: waterfallColor(amount, total),
                    }}
                  />
                )}
              </span>
              <span className="text-right font-medium">
                {!total && amount > 0 ? "+" : ""}
                {formatAccountCurrency(amount, currency)}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function waterfallColor(amount: number, total: boolean) {
  if (total) return "var(--muted-foreground)";
  return amount > 0 ? "var(--chart-1)" : "var(--chart-3)";
}

function PropertyTransfers({ selected, currency }: TrendProps) {
  const transfers = selected.flatMap(
    (period) => period.propertyTransfers ?? [],
  );
  if (!transfers.length) return null;
  const total = sumAmounts(...transfers.map((t) => t.amount));
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        Transfers into property · {formatAccountCurrency(total, currency)}
      </summary>
      <p className="my-2">
        Moving existing savings into a home leaves spending and saving
        unchanged. Each transfer follows the paying account. Home equity follows
        the ownership split.
      </p>
      {transfers.map((t) => (
        <p key={t.id}>
          {day(t.date)} · {t.from} → {t.to} ·{" "}
          {formatAccountCurrency(t.amount, currency)}
        </p>
      ))}
    </details>
  );
}

function TrendGaps({ points, currency }: TrendPointProps) {
  const gaps = points.filter((p) => p.gap);
  if (!gaps.length) return null;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        Why some pay periods have gaps
      </summary>
      <p className="my-2">
        Property purchases can use earlier savings. Where the records cannot
        separate spending from saving, the chart leaves both blank.
      </p>
      {gaps.map((p) => (
        <p key={p.date}>
          {day(p.date)} · {p.gap}
          {p.funding
            ? ` · ${formatAccountCurrency(p.funding, currency)} as recorded`
            : ""}
        </p>
      ))}
    </details>
  );
}

function TrendTable({ points, currency }: TrendPointProps) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer">
        View monthly equivalents by period
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
          <caption className="sr-only">
            Monthly equivalents after inflation
          </caption>
          <thead>
            <tr>
              <th scope="col" className="text-left">
                Period ending
              </th>
              {lines.map((line) => (
                <th scope="col" key={line.id} className="pl-4">
                  {line.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.date}>
                <th scope="row" className="py-1 text-left font-normal">
                  {day(point.date)}
                </th>
                {lines.map(({ id }) => (
                  <td key={id} className="pl-4">
                    {point[id] == null
                      ? "Unavailable"
                      : formatAccountCurrency(point[id], currency)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function TrendChart({
  points,
  currency,
  selected,
}: TrendProps & TrendPointProps) {
  const data = points.flatMap(
    ({ date, income, spending, saved, change }, i) => {
      const row = {
        time: parseISO(date).getTime(),
        income,
        spending,
        saved,
        change,
      };
      const start = selected[i]?.startDate;
      const previous = points[i - 1];
      return start && previous && start > previous.date
        ? [{ time: parseISO(start).getTime() }, row]
        : [row];
    },
  );
  return (
    <>
      <div className="flex flex-wrap gap-4 text-xs">
        {lines.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-1">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: s.color }}
            />
            {s.label}
          </span>
        ))}
      </div>
      <PlanningSeriesChart
        data={data}
        series={lines}
        label="Income, spending, saving and valuation changes after ONS CPIH"
        timeLabel={(value) => format(new Date(value), "MMM yy")}
        formatValue={(value) => formatCurrencyAxisTick(value, currency)}
        formatTooltipValue={(value) => formatAccountCurrency(value, currency)}
      />
      <TrendTable points={points} currency={currency} />
    </>
  );
}

function RealTrends({ selected, currency }: TrendProps) {
  const { reference, points } = purchasingPower(selected, currency);
  const known = points.filter((p) => p.spending != null);
  const first = known[0];
  const last = known.at(-1);
  const recorded = known.filter((p) => p.change != null);
  const money = (n: number) => formatAccountCurrency(n, currency);
  return (
    <>
      <TrendGaps points={points} currency={currency} />
      {reference && first && last && first !== last ? (
        <>
          <h3 className="border-t pt-4 font-medium">
            Monthly equivalents in {format(parseISO(reference), "MMM yyyy")}{" "}
            prices
          </h3>
          <p className="text-xs text-muted-foreground">
            Where transactions are missing, spending and saving are estimated
            from balance changes. These can include investment returns.
          </p>
          <TrendChart points={points} selected={selected} currency={currency} />
          <p className="text-sm">
            Change from {day(first.date)} to {day(last.date)} · Income{" "}
            {money(last.income - first.income)} · Spending{" "}
            {money(last.spending - first.spending)} · Saving{" "}
            {money(last.saved - first.saved)}
          </p>
          {recorded.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Valuation changes exceeded spending in{" "}
              {
                recorded.filter(
                  (p) => p.change != null && p.change > p.spending,
                ).length
              }{" "}
              and income in{" "}
              {
                recorded.filter((p) => p.change != null && p.change > p.income)
                  .length
              }{" "}
              of {recorded.length} periods with recorded flows.
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Real trends need two complete spending periods with observed GBP
          inflation.
        </p>
      )}
    </>
  );
}

export function WealthAttribution() {
  const {
    financialIndependence,
    investmentPerformance,
    netWorthData,
    baseCurrency,
  } = useAssetTracker(select);
  const periods = financialIndependence.periods;
  const [range, setRange] = useState<CalendarRange>(null);
  const dates = periods[0]
    ? [periods[0].startDate, ...periods.map((p) => p.endDate)]
    : [];
  const [start, end] = visibleWindow(dates, range);
  const selected = periods.slice(start, end);
  const groups = useMemo(
    () => (periods.length ? investmentPerformance("observed") : []),
    [investmentPerformance, periods.length],
  );
  const result = wealthBridge(selected, netWorthData, groups, baseCurrency);
  if (!result) return null;
  return (
    <section
      className="min-w-0 space-y-4 rounded-xl border p-4 sm:p-6"
      aria-label="Net worth changes"
    >
      <h2 className="text-xl font-semibold">What changed your net worth?</h2>
      <PlanningDateRange
        name="Net worth changes"
        dates={dates.map((date, i) =>
          i === start && selected[0] ? selected[0].startDate : date,
        )}
        precision="day"
        range={[start, end]}
        onChange={(indices) => setRange(selectedDates(dates, indices))}
      />
      <Waterfall result={result} currency={baseCurrency} />
      <p className="text-xs text-muted-foreground">
        Saving excludes property contributions and debt principal. Exchange
        rates show the effect of converting closing balances at the new rates.
        Unattributed includes missing valuations and unexplained changes.{" "}
        {result.uncertain > 0 &&
          `Periods with incomplete evidence · ${result.uncertain}. `}
        {result.gaps > 0 && `Gaps between periods · ${result.gaps}.`}
      </p>
      <PropertyTransfers selected={selected} currency={baseCurrency} />
      <RealTrends selected={selected} currency={baseCurrency} />
    </section>
  );
}
