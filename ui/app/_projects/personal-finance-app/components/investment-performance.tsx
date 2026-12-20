"use client";

import { format, parseISO } from "date-fns";
import { useState } from "react";
import {
  type Currency,
  type PerformanceGroup,
  type PerformanceSeries,
  summarizePerformance,
} from "@/app/_projects/personal-finance-app/domain";
import {
  ASSET_TYPE_LABELS,
  formatAnnualRate,
  formatCurrency,
  formatCurrencyAxisTick,
} from "@/app/_projects/personal-finance-app/lib";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  annualBenchmark,
  performanceHistory,
  replayBenchmark,
} from "../domain/performanceComparison";
import { marketThrough, ukMarketHistory } from "../domain/ukMarketHistory";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import { PlanningSeriesChart } from "./planning-series-chart";
import { UKMarketSources } from "./uk-market-sources";

function groupName(group: PerformanceGroup) {
  return group === "financial"
    ? "Financial portfolio"
    : ASSET_TYPE_LABELS[group];
}

function benchmarks(
  groups: readonly PerformanceSeries[],
  series: PerformanceSeries,
  currency: Currency,
  result: { start: string; end: string },
  benchmark: string,
) {
  const choices = groups
    .filter((g) => g.group !== series.group && g.points.length > 1)
    .map((g) => ({
      group: String(g.group),
      label: groupName(g.group),
      points: g.points,
    }));
  if (currency === "GBP")
    for (const column of [1, 2] as const) {
      choices.push({
        group: `jst${column}`,
        label: column === 1 ? "UK equities" : "UK bonds",
        points:
          benchmark === `jst${column}` || !choices.length
            ? annualBenchmark(
                ukMarketHistory.map((y) => [y[0], y[column]]),
                result.start,
                result.end,
              )
            : [],
      });
    }
  return choices;
}
function comparisonLines(
  mode: string,
  series: PerformanceSeries,
  reference: string | undefined,
  fee: string,
  currency: Currency,
): [string, string][] {
  if (mode === "Same deposits")
    return [
      ["balance", groupName(series.group)],
      ["benchmark", reference ?? "Benchmark"],
      ...(Number(fee) > 0
        ? [["feeDrag", "Fee impact"] as [string, string]]
        : []),
    ];
  if (mode === "Drawdown") return [["drawdown", "Below previous peak"]];
  if (mode === "Rolling year")
    return [
      ["rolling", "Nominal"],
      ...(currency === "GBP"
        ? [["real", "After ONS CPIH"] as [string, string]]
        : []),
    ];
  return [["totalReturn", "Cumulative return"]];
}
function comparisonWarning(
  missingAnnual: boolean,
  hasData: boolean,
  hasReference: boolean,
  fee: string,
) {
  if (missingAnnual)
    return "Choose at least a year with matching monthly valuations.";
  if (hasData) return null;
  if (!hasReference) return "No other asset group has comparable observations.";
  if (fee === "" || Number(fee) < 0 || Number(fee) >= 100)
    return "Enter a fee from 0 to under 100%.";
  return "The benchmark needs prices for this range and enough funds to cover each withdrawal. Try a shorter period.";
}
function drawdownMessage(history: ReturnType<typeof performanceHistory>) {
  const first = history[0];
  if (!first) return "No valuations in this range.";
  const bottom = history.reduce(
    (worst, point) => (point.drawdown < worst.drawdown ? point : worst),
    first,
  );
  const recovery = history.find(
    (point) => point.date > bottom.date && point.drawdown >= -1e-10,
  );
  if (bottom.drawdown >= 0)
    return "No fall below a previous peak in this range.";
  const status = recovery
    ? `recovered ${format(parseISO(recovery.date), "MMM yyyy")}`
    : "no recovery in range";
  return `Largest fall ${formatAnnualRate(bottom.drawdown)} in ${format(parseISO(bottom.date), "MMM yyyy")} · ${status}`;
}

type PerformanceData = ReturnType<typeof chartData>;
function ComparisonControls({
  chart,
  currency,
  fee,
  setFee,
  setBenchmark,
}: Readonly<{
  chart: PerformanceData;
  currency: Currency;
  fee: string;
  setFee: (v: string) => void;
  setBenchmark: (v: string) => void;
}>) {
  const { choices, reference, last } = chart;
  if (!reference) return null;
  return (
    <div className="flex flex-wrap items-end gap-3 text-sm">
      <label className="grid gap-1">
        <span>Compare with</span>
        <select
          className="h-9 rounded-md border bg-background px-2"
          value={reference.group}
          onChange={(e) => setBenchmark(e.target.value)}
        >
          {choices.map((g) => (
            <option key={g.group} value={g.group}>
              {g.label}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="benchmark-fee" className="grid gap-1">
        Extra annual fee (%)
        <Input
          id="benchmark-fee"
          className="w-24"
          type="number"
          min="0"
          step="any"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
        />
      </label>
      {last && (
        <p className="pb-2 tabular-nums">
          {formatCurrency(last.balance - last.benchmark, currency)} vs benchmark
          · {formatCurrency(last.feeDrag, currency)} lost to extra fees
        </p>
      )}
    </div>
  );
}
function ReturnPlot({
  chart,
  currency,
  series,
  mode,
}: Readonly<{
  chart: PerformanceData;
  currency: Currency;
  series: PerformanceSeries;
  mode: string;
}>) {
  const { warning, lines, data, compare } = chart;
  if (warning)
    return <p className="text-sm text-muted-foreground">{warning}</p>;
  return (
    <>
      <PlanningSeriesChart
        data={data.map((point) => ({
          ...point,
          date: undefined,
          time: parseISO(point.date).getTime(),
        }))}
        series={lines.map(([id, label], i) => ({
          id,
          label,
          color: `var(--chart-${i + 1})`,
        }))}
        label={`${groupName(series.group)} ${mode.toLowerCase()}`}
        timeLabel={(timestamp) => format(new Date(timestamp), "MMM yyyy")}
        formatValue={
          compare
            ? (value) => formatCurrencyAxisTick(value, currency)
            : formatAnnualRate
        }
        formatTooltipValue={
          compare
            ? (value) => formatCurrency(value, currency)
            : formatAnnualRate
        }
      />
      <div className="flex flex-wrap gap-4 text-xs">
        {lines.map(([id, label], i) => (
          <span key={id} className="inline-flex items-center gap-1">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: `var(--chart-${i + 1})` }}
            />
            {label}
          </span>
        ))}
      </div>
    </>
  );
}
function ReturnNotes({
  chart,
  mode,
  currency,
}: Readonly<{
  chart: PerformanceData;
  mode: string;
  currency: Currency;
}>) {
  const { compare, history, reference } = chart;
  return (
    <>
      {mode === "Drawdown" && (
        <p className="text-sm">{drawdownMessage(history)}</p>
      )}
      {mode === "Rolling year" && (
        <p className="text-xs text-muted-foreground">
          Each point compares the same month a year earlier. Gaps mean a missing
          valuation{currency === "GBP" && " or CPIH observation"}.
        </p>
      )}
      {compare && reference && (
        <BenchmarkNotes
          reference={reference}
          first={chart.first}
          last={chart.last}
          currency={currency}
        />
      )}
    </>
  );
}

function BenchmarkNotes({
  reference,
  first,
  last,
  currency,
}: Readonly<{
  reference: NonNullable<PerformanceData["reference"]>;
  first: PerformanceData["first"];
  last: PerformanceData["last"];
  currency: Currency;
}>) {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {reference.group.startsWith("jst") ? (
          <>
            Annual UK total returns include reinvested income in GBP. Growth
            within each year is estimated.
          </>
        ) : (
          <>
            Uses your other accounts’ linked returns in {currency}, including
            growth and fees reflected in balances. Coverage{" "}
            {reference.points[0]?.date} to {reference.points.at(-1)?.date}.
          </>
        )}{" "}
        {first &&
          last &&
          `Comparison starts ${first.date}. Comparison ends ${last.date}. `}
        Deposits and withdrawals use their original dates. Between nearby
        observations, growth is estimated at a steady rate. The extra fee
        applies only to the benchmark.
      </p>
      {reference.group.startsWith("jst") && <UKMarketSources />}
    </>
  );
}
function ReturnMode({
  mode,
  setMode,
}: Readonly<{
  mode: string;
  setMode: (v: string) => void;
}>) {
  return (
    <div className="flex flex-wrap gap-1">
      {["Cumulative return", "Rolling year", "Drawdown", "Same deposits"].map(
        (label) => (
          <Button
            key={label}
            type="button"
            size="sm"
            variant={mode === label ? "secondary" : "ghost"}
            aria-pressed={mode === label}
            onClick={() => setMode(label)}
          >
            {label}
          </Button>
        ),
      )}
    </div>
  );
}
function rebaseReturns(series: PerformanceSeries, start: number, end: number) {
  const openingGrowth = 1 + (series.points[start]?.totalReturn ?? 0);
  const visible = series.points
    .slice(start, end + 1)
    .map(({ date, totalReturn }) => ({
      date,
      totalReturn:
        openingGrowth > 0 ? (1 + totalReturn) / openingGrowth - 1 : totalReturn,
    }));
  return visible;
}
function PeriodReturn({
  group,
  result,
}: Readonly<{
  group: PerformanceGroup;
  result: NonNullable<ReturnType<typeof summarizePerformance>>;
}>) {
  return (
    <>
      <h3 className="font-medium">{groupName(group)} cumulative return</h3>
      <p className="text-sm text-muted-foreground">
        From {format(parseISO(result.start), "d MMM yyyy")} to{" "}
        {format(parseISO(result.end), "d MMM yyyy")},{" "}
        {performanceRate(result.nominal, result.annualized)}
        {result.real != null &&
          `, ${performanceRate(result.real, result.annualized)} after ONS CPIH`}
        .
      </p>
    </>
  );
}
function PerformanceChart({
  series,
  currency,
  groups,
}: Readonly<{
  series: PerformanceSeries;
  currency: Currency;
  groups: readonly PerformanceSeries[];
}>) {
  const [mode, setMode] = useState("Cumulative return");
  const [benchmark, setBenchmark] = useState("");
  const [fee, setFee] = useState("0");
  const [range, setRange] = useState<[number, number] | null>(null);
  const [start, end] = planningDateWindow(series.points.length, range);
  const visible = rebaseReturns(series, start, end);
  const result = summarizePerformance(visible, currency);
  if (result == null) return null;
  const chart = chartData({
    groups,
    series,
    currency,
    visible,
    result,
    mode,
    benchmark,
    fee,
  });
  return (
    <div className="space-y-3 border-t pt-4">
      <PeriodReturn group={series.group} result={result} />
      <ReturnMode mode={mode} setMode={setMode} />
      {chart.compare && (
        <ComparisonControls
          chart={chart}
          currency={currency}
          fee={fee}
          setFee={setFee}
          setBenchmark={setBenchmark}
        />
      )}
      <ReturnPlot
        chart={chart}
        series={series}
        mode={mode}
        currency={currency}
      />
      <ReturnNotes chart={chart} mode={mode} currency={currency} />

      <PlanningDateRange
        name="Performance"
        dates={series.points.map(({ date }) => date)}
        range={[start, end]}
        onChange={setRange}
      />
    </div>
  );
}

function performanceRate(rate: number | null, annualized: boolean) {
  if (rate == null) return "—";
  return `${formatAnnualRate(rate)}${annualized ? "/yr" : " total"}`;
}

type PerformanceTableProps = {
  currency: Currency;
  selected?: PerformanceSeries;
  setGroup: (group: PerformanceGroup) => void;
};
function GroupRow({
  currency,
  item,
  selected,
  setGroup,
}: PerformanceTableProps & { item: PerformanceSeries }) {
  const summary = summarizePerformance(item.points, currency);
  return (
    <tr key={item.group}>
      <th scope="row" className="px-2 py-2 text-left font-medium">
        {summary ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-auto px-0 hover:underline aria-pressed:underline"
            aria-pressed={selected?.group === item.group}
            onClick={() => setGroup(item.group)}
          >
            {groupName(item.group)}
          </Button>
        ) : (
          groupName(item.group)
        )}
        {item.excludedAccountCount > 0 && (
          <span className="block text-xs font-normal text-muted-foreground">
            {item.accountCount} of{" "}
            {item.accountCount + item.excludedAccountCount} accounts have enough
            valuations
          </span>
        )}
        {!summary && item.accountCount > 0 && (
          <span className="block text-xs font-normal text-muted-foreground">
            Needs comparable valuations
          </span>
        )}
        {summary && item.includesEstimatedCashInterest && (
          <span className="block text-xs font-normal text-muted-foreground">
            Includes estimated interest
          </span>
        )}
      </th>
      <td className="px-2 py-2 text-right tabular-nums">
        {performanceRate(
          summary?.nominal ?? null,
          summary?.annualized ?? false,
        )}
      </td>
      {currency === "GBP" && (
        <td className="px-2 py-2 text-right tabular-nums">
          {performanceRate(summary?.real ?? null, summary?.annualized ?? false)}
        </td>
      )}
    </tr>
  );
}
function PerformanceTable({
  currency,
  series,
  selected,
  setGroup,
}: PerformanceTableProps & { series: readonly PerformanceSeries[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th scope="col" className="px-2 py-2">
              Asset group
            </th>
            <th scope="col" className="px-2 py-2 text-right">
              Nominal
            </th>
            {currency === "GBP" && (
              <th scope="col" className="px-2 py-2 text-right">
                After ONS CPIH
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y">
          {series.map((item) => (
            <GroupRow
              key={item.group}
              item={item}
              currency={currency}
              selected={selected}
              setGroup={setGroup}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function InvestmentPerformance({
  series,
  currency,
}: Readonly<{
  series: readonly PerformanceSeries[];
  currency: Currency;
}>) {
  const [group, setGroup] = useState<PerformanceGroup>("financial");
  if (series.length === 0) return null;
  const selected =
    series.find((item) => item.group === group && item.points.length > 1) ??
    series.find((item) => item.points.length > 1);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Investment performance</h2>
        </CardTitle>
        <CardDescription>
          Choose an asset group to see its return history.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <PerformanceTable
          currency={currency}
          series={series}
          selected={selected}
          setGroup={setGroup}
        />
        <p className="text-xs text-muted-foreground">
          Returns use linked Modified Dietz and can cover different periods.
          Record deposits and withdrawals to keep them out of investment gains.
          The financial portfolio excludes property and debts. Property returns
          use the gross value before mortgage debt. Cash interest uses saved
          rates and balances. Unexplained cash movements count as deposits or
          withdrawals at the next recorded balance.
        </p>
        {selected && (
          <PerformanceChart
            groups={series}
            key={selected.group}
            series={selected}
            currency={currency}
          />
        )}
      </CardContent>
    </Card>
  );
}

function chartData({
  groups,
  series,
  currency,
  visible,
  result,
  mode,
  benchmark,
  fee,
}: {
  groups: readonly PerformanceSeries[];
  series: PerformanceSeries;
  currency: Currency;
  visible: PerformanceSeries["points"];
  result: { start: string; end: string };
  mode: string;
  benchmark: string;
  fee: string;
}) {
  const history = performanceHistory(visible, currency);
  const cutoff = `${marketThrough + 1}-01-01`;
  const covered = visible.findLast((point) => point.date <= cutoff)?.date;
  const choices = benchmarks(
    groups,
    series,
    currency,
    { start: result.start, end: covered ?? result.end },
    benchmark,
  );
  const reference =
    choices.find((g) => g.group === benchmark) ??
    choices.find((g) => g.group === "cash") ??
    choices[0];
  const compare = mode === "Same deposits";
  const replay =
    compare && reference && fee !== ""
      ? replayCommonRange(series, visible, reference.points, Number(fee) / 100)
      : [];
  const first = replay[0];
  const last = replay.at(-1);
  const lines = comparisonLines(mode, series, reference?.label, fee, currency);
  const data = compare ? replay : history;
  const missingAnnual =
    mode === "Rolling year" && !history.some((point) => point.rolling != null);
  const warning = comparisonWarning(
    missingAnnual,
    data.length > 0,
    !!reference,
    fee,
  );
  return {
    history,
    choices,
    reference,
    compare,
    first,
    last,
    lines,
    data,
    warning,
  };
}

// Use actual selected portfolio valuations on both edges. replayBenchmark
// still rejects missing prices and unfundable withdrawals inside the range.
function replayCommonRange(
  series: PerformanceSeries,
  visible: PerformanceSeries["points"],
  index: PerformanceSeries["points"],
  fee: number,
) {
  const from = index[0]?.date;
  const through = index.at(-1)?.date;
  if (!from || !through) return [];
  const start = visible.find((point) => point.date >= from)?.date;
  const end = visible.findLast((point) => point.date <= through)?.date;
  if (!start || !end || start >= end) return [];
  return replayBenchmark(series, index, start, end, fee);
}
