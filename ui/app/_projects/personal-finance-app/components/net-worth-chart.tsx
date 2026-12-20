"use client";

import { format, parseISO } from "date-fns";
import { type ReactNode, useMemo, useRef, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  type DotItemDotProps,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  type Currency,
  DEFAULT_BASE_CURRENCY,
  hasFxExposure,
  type NetWorthDataPoint,
  toFxImpactTimeSeries,
} from "@/app/_projects/personal-finance-app/domain";
import {
  ACCOUNT_COLORS,
  formatCurrency,
  formatCurrencyAxisTick,
  todayIsoDate,
} from "@/app/_projects/personal-finance-app/lib";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { cn } from "@/lib/generic/styles";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";

const LONG_PRESS_MS = 450;

function seriesColor(index: number): string {
  return ACCOUNT_COLORS[index % ACCOUNT_COLORS.length] ?? ACCOUNT_COLORS[0];
}

function carryLatestValue(data: NetWorthDataPoint[]): NetWorthDataPoint[] {
  const last = data.at(-1);
  const today = todayIsoDate();
  return last && last.date < today ? [...data, { ...last, date: today }] : data;
}

function formatSignedCurrency(value: number, currency: Currency): string {
  const sign = value >= 0 ? "+" : "−";
  return `${sign}${formatCurrency(Math.abs(Math.round(value)), currency)}`;
}

interface NetWorthChartProps {
  data: NetWorthDataPoint[];
  currency?: Currency;
  baseCurrencyData?: NetWorthDataPoint[];
  householdBaseCurrency?: Currency;
  currencyControl?: ReactNode;
}

type ChartMode = "value" | "fxImpact";
type ChartDataValue = string | number | null | undefined;
type RenderedChartDataPoint = Record<string, ChartDataValue>;

function marketChartLabel(withAccounts: boolean) {
  return withAccounts
    ? "Market net worth by account over time"
    : "Market net worth over time";
}

function chartTime(point: RenderedChartDataPoint) {
  return parseISO(String(point.date)).getTime();
}

const netWorthKeys = new Set(["date", "total", "estimatedTotal"]);

function valueChartData(
  data: NetWorthDataPoint[],
  showAccounts: boolean,
): RenderedChartDataPoint[] {
  return data.map(
    (point) =>
      Object.fromEntries(
        Object.entries(point).filter(
          ([key]) =>
            key !== "conversion" && (showAccounts || netWorthKeys.has(key)),
        ),
      ) as RenderedChartDataPoint,
  );
}

type CalendarRange = readonly [string, string] | null;

function visibleWindow(dates: string[], range: CalendarRange) {
  if (!range || dates.length < 2) return planningDateWindow(dates.length, null);
  // Snap missing endpoints inward, keeping two dates when the window collapses.
  const first = dates.findIndex((date) => date >= range[0]);
  const last = dates.findLastIndex((date) => date <= range[1]);
  const start = first === -1 ? dates.length - 1 : first;
  return planningDateWindow(dates.length, [start, Math.max(1, last)]);
}

function selectedDates(
  dates: string[],
  indices: [number, number] | null,
): CalendarRange {
  if (!indices || (indices[0] === 0 && indices[1] === dates.length - 1))
    return null;
  const from = dates[indices[0]];
  const to = dates[indices[1]];
  return from && to ? [from, to] : null;
}

function periodLabel(range: CalendarRange, from?: string, to?: string) {
  if (range == null) return "all time";
  return from && to
    ? `${format(parseISO(from), "d MMM yyyy")} to ${format(parseISO(to), "d MMM yyyy")}`
    : "the selected period";
}

function accountNames(data: NetWorthDataPoint[]) {
  const names = new Set<string>();
  for (const point of data) {
    for (const [name, value] of Object.entries(point)) {
      if (!netWorthKeys.has(name) && typeof value === "number") names.add(name);
    }
  }
  return [...names];
}

function selectedPoint(
  point: NetWorthDataPoint,
  names: string[],
): NetWorthDataPoint {
  let total = 0;
  for (const name of names) {
    const value = point[name];
    // A missing entry can mean a closed or unopened account on a complete
    // date, but an incomplete valuation cannot establish a zero balance.
    if (value === null || (value === undefined && point.total == null))
      return { ...point, total: null, estimatedTotal: undefined };
    if (typeof value === "number") total += value;
  }
  return { ...point, total, estimatedTotal: undefined };
}

function netWorthConfig(seriesNames: string[], isFiltered: boolean) {
  const chartConfig: ChartConfig = {
    total: {
      label: isFiltered ? "Selected total" : "Net worth",
      color: "var(--foreground)",
    },
    estimatedTotal: {
      label: "Estimated net worth",
      color: "hsl(220, 10%, 55%)",
    },
    actualTotal: {
      label: "Actual net worth",
      color: "var(--foreground)",
    },
    fixedRateTotal: {
      label: "At fixed start rates",
      color: "hsl(220, 70%, 55%)",
    },
    impact: {
      label: "FX impact on net worth",
      color: "hsl(220, 70%, 55%)",
    },
  };
  for (const [i, name] of seriesNames.entries()) {
    chartConfig[name] = {
      label: name,
      color: seriesColor(i),
    };
  }

  return chartConfig;
}

function valueChange(chartData: NetWorthDataPoint[]) {
  const first = chartData[0];
  const latest = chartData[chartData.length - 1];
  const change =
    first?.total != null && latest?.total != null && chartData.length > 1
      ? latest.total - first.total
      : null;
  const changePercent =
    change != null && first?.total != null && first.total !== 0
      ? change / Math.abs(first.total)
      : null;
  return { change, changePercent };
}

export function NetWorthChart({
  data,
  currency = DEFAULT_BASE_CURRENCY,
  baseCurrencyData = data,
  householdBaseCurrency = currency,
  currencyControl,
}: Readonly<NetWorthChartProps>) {
  const [range, setRange] = useState<CalendarRange>(null);
  const [chartMode, setChartMode] = useState<ChartMode>("value");
  const [showAccounts, setShowAccounts] = useState(false);
  const fullData = useMemo(() => carryLatestValue(data), [data]);
  const dates = useMemo(() => fullData.map(({ date }) => date), [fullData]);
  const [start, end] = visibleWindow(dates, range);
  const from = dates[start];
  const to = dates[end];
  const rangedData = useMemo(
    () => fullData.slice(start, end + 1),
    [fullData, start, end],
  );
  const rangedBaseCurrencyData = useMemo(
    () =>
      carryLatestValue(baseCurrencyData).filter(
        ({ date }) =>
          (from == null || date >= from) && (to == null || date <= to),
      ),
    [baseCurrencyData, from, to],
  );
  const canShowFxImpact = useMemo(
    () => hasFxExposure(baseCurrencyData, householdBaseCurrency),
    [baseCurrencyData, householdBaseCurrency],
  );
  const showingFxImpact = chartMode === "fxImpact" && canShowFxImpact;
  const fxImpactData = useMemo(
    () => toFxImpactTimeSeries(rangedBaseCurrencyData, householdBaseCurrency),
    [rangedBaseCurrencyData, householdBaseCurrency],
  );

  const seriesNames = useMemo(
    () => (showAccounts ? accountNames(rangedData) : []),
    [rangedData, showAccounts],
  );
  const hasEstimatedTotal = rangedData.some(
    (point) => point.estimatedTotal != null,
  );
  const unstackedSeries = useMemo(
    () =>
      new Set(
        seriesNames.filter((name) =>
          data.some((point) => Number(point[name]) < 0),
        ),
      ),
    [data, seriesNames],
  );

  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const selected = seriesNames.filter((name) => !hidden.has(name));
  const visibleSeriesNames = selected.length ? selected : seriesNames;
  const isFiltered = visibleSeriesNames.length < seriesNames.length;
  const chartData = isFiltered
    ? rangedData.map((point) => selectedPoint(point, visibleSeriesNames))
    : rangedData;
  const chartCurrency = showingFxImpact ? householdBaseCurrency : currency;
  const effectiveHidden = isFiltered ? hidden : new Set<string>();
  const renderedChartData = showingFxImpact
    ? fxImpactData
    : valueChartData(chartData, showAccounts);

  const { change, changePercent } = valueChange(chartData);
  const latestFxImpact = fxImpactData.at(-1)?.impact;
  const rangeLabel = periodLabel(range, from, to);
  const lastRecorded = data.at(-1)?.date;
  const carriedFrom =
    to && lastRecorded && to > lastRecorded ? lastRecorded : null;

  function soloSeries(name: string) {
    const reset =
      visibleSeriesNames.length === 1 && visibleSeriesNames.includes(name);
    setHidden(
      new Set(reset ? [] : seriesNames.filter((other) => other !== name)),
    );
  }

  function toggleSeries(name: string) {
    const next = new Set(
      seriesNames.filter((item) => effectiveHidden.has(item)),
    );
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setHidden(next.size === seriesNames.length ? new Set() : next);
  }

  if (data.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Market net worth over time</CardTitle>
          <CardDescription>
            Logged market valuations and estimated investment values.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            Record an account balance to start net worth history.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <NetWorthChartHeader
        canShowFxImpact={canShowFxImpact}
        change={change}
        changePercent={changePercent}
        currency={currency}
        currencyControl={currencyControl}
        householdBaseCurrency={householdBaseCurrency}
        isFiltered={isFiltered}
        latestFxImpact={latestFxImpact}
        onModeChange={setChartMode}
        onToggleAccounts={() => setShowAccounts((current) => !current)}
        rangeLabel={rangeLabel}
        showAccounts={showAccounts}
        showingFxImpact={showingFxImpact}
      />
      <CardContent className="px-2 sm:px-6">
        <ChartContainer
          config={netWorthConfig(seriesNames, isFiltered)}
          className="aspect-auto w-full"
          role="img"
          aria-label={
            showingFxImpact
              ? "Currency impact on net worth over time"
              : marketChartLabel(showAccounts)
          }
        >
          <ResponsiveContainer width="100%" height={400}>
            <ComposedChart
              accessibilityLayer
              data={renderedChartData}
              margin={{ top: 10, right: 30, left: 20, bottom: 5 }}
            >
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              <XAxis
                dataKey={chartTime}
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(time: number) => format(time, "MMM yy")}
                className="text-xs"
              />
              <YAxis
                className="text-xs"
                tickFormatter={(value: number) =>
                  formatCurrencyAxisTick(value, chartCurrency)
                }
              />
              <ReferenceLine y={0} className="stroke-muted-foreground" />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    formatHeading={(time) => format(Number(time), "d MMM yyyy")}
                    formatValue={(value) =>
                      formatCurrency(Number(value), chartCurrency)
                    }
                  />
                }
              />
              <NetWorthChartSeries
                hasEstimatedTotal={hasEstimatedTotal}
                hidden={effectiveHidden}
                isFiltered={isFiltered}
                seriesNames={seriesNames}
                unstackedSeries={unstackedSeries}
                showingFxImpact={showingFxImpact}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartContainer>
        {!showingFxImpact &&
          visibleSeriesNames.some((name) => unstackedSeries.has(name)) && (
            <p className="mt-2 text-xs text-muted-foreground">
              Accounts that have had a negative balance are shown as lines at
              their recorded values.
            </p>
          )}
        {carriedFrom && (
          <p className="my-2 text-xs text-muted-foreground">
            The final point carries forward the valuation from{" "}
            {format(parseISO(carriedFrom), "d MMM yyyy")}.
          </p>
        )}
        <PlanningDateRange
          name="Net worth"
          dates={dates}
          range={[start, end]}
          precision="day"
          onChange={(next) => setRange(selectedDates(dates, next))}
        />
        <NetWorthChartLegend
          hasEstimatedTotal={hasEstimatedTotal}
          hidden={effectiveHidden}
          isFiltered={isFiltered}
          onReset={() => setHidden(new Set())}
          onSolo={soloSeries}
          onToggle={toggleSeries}
          seriesNames={seriesNames}
          showingFxImpact={showingFxImpact}
        />
        <NetWorthDataTable
          chartData={chartData}
          currency={currency}
          fxImpactData={fxImpactData}
          householdBaseCurrency={householdBaseCurrency}
          isFiltered={isFiltered}
          seriesNames={visibleSeriesNames}
          showingFxImpact={showingFxImpact}
        />
      </CardContent>
    </Card>
  );
}

interface NetWorthChartHeaderProps {
  canShowFxImpact: boolean;
  change: number | null;
  changePercent: number | null;
  currency: Currency;
  currencyControl?: ReactNode;
  householdBaseCurrency: Currency;
  isFiltered: boolean;
  latestFxImpact?: number | null;
  onModeChange(mode: ChartMode): void;
  onToggleAccounts(): void;
  rangeLabel: string;
  showAccounts: boolean;
  showingFxImpact: boolean;
}

function NetWorthChartHeader({
  canShowFxImpact,
  change,
  changePercent,
  currency,
  currencyControl,
  householdBaseCurrency,
  isFiltered,
  latestFxImpact,
  onModeChange,
  onToggleAccounts,
  rangeLabel,
  showAccounts,
  showingFxImpact,
}: Readonly<NetWorthChartHeaderProps>) {
  return (
    <CardHeader>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardTitle>
          {showingFxImpact
            ? "Currency impact on net worth"
            : "Market net worth over time"}
        </CardTitle>
        <div className="flex flex-wrap justify-end gap-2">
          {showingFxImpact ? null : currencyControl}
          {canShowFxImpact && (
            <fieldset className="flex min-w-0 gap-1 border-0 p-0">
              <legend className="sr-only">Chart view</legend>
              <Button
                variant={!showingFxImpact ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={!showingFxImpact}
                className="min-h-11"
                onClick={() => onModeChange("value")}
              >
                Value
              </Button>
              <Button
                variant={showingFxImpact ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={showingFxImpact}
                className="min-h-11"
                onClick={() => onModeChange("fxImpact")}
              >
                FX impact
              </Button>
            </fieldset>
          )}
          {!showingFxImpact && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={showAccounts}
              onClick={onToggleAccounts}
            >
              {showAccounts ? "Hide accounts" : "Show accounts"}
            </Button>
          )}
        </div>
      </div>
      <NetWorthChartSummary
        change={change}
        changePercent={changePercent}
        currency={currency}
        householdBaseCurrency={householdBaseCurrency}
        isFiltered={isFiltered}
        latestFxImpact={latestFxImpact}
        rangeLabel={rangeLabel}
        showingFxImpact={showingFxImpact}
      />
      {showingFxImpact ? (
        <CardDescription>
          This shows the difference in {householdBaseCurrency} between actual
          net worth and the same portfolio valued at fixed start rates. Positive
          values mean currency movements added value. Holdings, prices, cash
          flows, account openings, and closures stay the same in both
          calculations.
        </CardDescription>
      ) : (
        <CardDescription>
          Assets less liabilities, using logged valuations. A dashed line shows
          estimates where investment valuations are missing.
        </CardDescription>
      )}
    </CardHeader>
  );
}

function NetWorthChartSummary({
  change,
  changePercent,
  currency,
  householdBaseCurrency,
  isFiltered,
  latestFxImpact,
  rangeLabel,
  showingFxImpact,
}: Readonly<
  Pick<
    NetWorthChartHeaderProps,
    | "change"
    | "changePercent"
    | "currency"
    | "householdBaseCurrency"
    | "isFiltered"
    | "latestFxImpact"
    | "rangeLabel"
    | "showingFxImpact"
  >
>) {
  if (showingFxImpact) {
    if (latestFxImpact == null) {
      return (
        <p className="text-sm text-muted-foreground">
          FX impact is unavailable for the latest chart point.
        </p>
      );
    }
    return (
      <p className="text-sm">
        <span className="font-semibold">
          {formatCurrency(Math.abs(latestFxImpact), householdBaseCurrency)}
        </span>{" "}
        <span className="text-muted-foreground">
          {latestFxImpact >= 0
            ? "added to household net worth"
            : "removed from household net worth"}{" "}
          by currency movements over {rangeLabel}
        </span>
      </p>
    );
  }
  if (change == null) return null;
  return (
    <p className="text-sm">
      <span className="font-semibold">
        {formatSignedCurrency(change, currency)}
      </span>
      {changePercent != null && (
        <span className="font-semibold">
          {" "}
          ({(changePercent * 100).toFixed(1)}%)
        </span>
      )}{" "}
      <span className="text-muted-foreground">
        {isFiltered ? "for the selected accounts " : ""}over {rangeLabel}
      </span>
    </p>
  );
}

function isolatedDot({ cx, cy, points, index, stroke }: DotItemDotProps) {
  if (cx == null || cy == null) return null;
  if (points[index - 1]?.y != null || points[index + 1]?.y != null) return null;
  return <circle cx={cx} cy={cy} r={3} fill={stroke} />;
}

function AccountSeries({
  name,
  index,
  standalone,
}: Readonly<{ name: string; index: number; standalone: boolean }>) {
  const color = seriesColor(index);
  return standalone ? (
    <Line type="linear" dataKey={name} stroke={color} dot={isolatedDot} />
  ) : (
    <Area
      type="monotone"
      dataKey={name}
      stackId="1"
      dot={isolatedDot}
      stroke={color}
      fill={color}
      fillOpacity={0.3}
    />
  );
}

function NetWorthChartSeries({
  hasEstimatedTotal,
  hidden,
  isFiltered,
  seriesNames,
  showingFxImpact,
  unstackedSeries,
}: Readonly<{
  hasEstimatedTotal: boolean;
  hidden: ReadonlySet<string>;
  isFiltered: boolean;
  seriesNames: string[];
  showingFxImpact: boolean;
  unstackedSeries: ReadonlySet<string>;
}>) {
  if (showingFxImpact) {
    return (
      <Area
        type="monotone"
        dataKey="impact"
        stroke="hsl(220, 70%, 55%)"
        strokeWidth={2.5}
        fill="hsl(220, 70%, 55%)"
        fillOpacity={0.2}
        dot={isolatedDot}
      />
    );
  }
  return (
    <>
      {seriesNames.map((name, i) =>
        hidden.has(name) ? null : (
          <AccountSeries
            key={name}
            name={name}
            index={i}
            standalone={unstackedSeries.has(name)}
          />
        ),
      )}
      <Line
        type="monotone"
        dataKey="total"
        stroke="var(--foreground)"
        strokeWidth={2.5}
        dot={isolatedDot}
      />
      {hasEstimatedTotal && !isFiltered && (
        <Line
          type="monotone"
          dataKey="estimatedTotal"
          stroke="hsl(220, 10%, 55%)"
          strokeWidth={2}
          strokeDasharray="6 4"
          dot={isolatedDot}
        />
      )}
    </>
  );
}

function NetWorthChartLegend({
  hasEstimatedTotal,
  hidden,
  isFiltered,
  onReset,
  onSolo,
  onToggle,
  seriesNames,
  showingFxImpact,
}: Readonly<{
  hasEstimatedTotal: boolean;
  hidden: ReadonlySet<string>;
  isFiltered: boolean;
  onReset(): void;
  onSolo(name: string): void;
  onToggle(name: string): void;
  seriesNames: string[];
  showingFxImpact: boolean;
}>) {
  if (showingFxImpact || seriesNames.length === 0) {
    return (
      <NetWorthKeys
        showingFxImpact={showingFxImpact}
        hasEstimatedTotal={hasEstimatedTotal}
      />
    );
  }
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
        {seriesNames.map((name, i) => (
          <LegendPill
            key={name}
            name={name}
            color={seriesColor(i)}
            isHidden={hidden.has(name)}
            onSolo={() => onSolo(name)}
            onToggle={() => onToggle(name)}
          />
        ))}
        {isFiltered && (
          <button
            type="button"
            className="min-h-11 rounded-full border px-3 py-2 text-xs font-medium hover:bg-accent"
            onClick={onReset}
          >
            Show all
          </button>
        )}
      </div>
      <p className="mt-2 text-center text-xs text-muted-foreground">
        Click an account to focus it · Ctrl/⌘-click or long-press to show/hide
        it
      </p>
    </>
  );
}

function NetWorthKeys({
  showingFxImpact,
  hasEstimatedTotal,
}: Readonly<{ showingFxImpact: boolean; hasEstimatedTotal: boolean }>) {
  if (showingFxImpact) {
    return (
      <div className="mt-4 flex flex-wrap items-center justify-center gap-4 text-xs font-medium">
        <ChartLineKey
          color="hsl(220, 70%, 55%)"
          label="FX impact on net worth"
        />
      </div>
    );
  }
  return (
    <div className="my-3 flex flex-wrap gap-4 text-xs">
      <ChartLineKey color="var(--foreground)" label="Net worth" />
      {hasEstimatedTotal && (
        <ChartLineKey
          color="hsl(220, 10%, 55%)"
          label="Estimated net worth"
          dashed
        />
      )}
    </div>
  );
}

function ChartLineKey({
  color,
  dashed,
  label,
}: Readonly<{ color: string; dashed?: boolean; label: string }>) {
  return (
    <span className="flex items-center gap-1.5">
      <svg aria-hidden="true" className="h-2 w-5" viewBox="0 0 20 8">
        <line
          x1="0"
          x2="20"
          y1="4"
          y2="4"
          stroke={color}
          strokeWidth="2"
          strokeDasharray={dashed ? "4 2" : undefined}
        />
      </svg>
      {label}
    </span>
  );
}

interface LegendPillProps {
  name: string;
  color: string;
  isHidden: boolean;
  onSolo(): void;
  onToggle(): void;
}

/**
 * Grafana-style legend entry: plain click focuses (solos) the series, a
 * modified click toggles it in/out. On touch there are no modifier keys, so
 * a long-press stands in for ctrl-click.
 */
function LegendPill({
  name,
  color,
  isHidden,
  onSolo,
  onToggle,
}: Readonly<LegendPillProps>) {
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);

  function startPress() {
    longPressFired.current = false;
    pressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      onToggle();
    }, LONG_PRESS_MS);
  }

  function cancelPress() {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  }

  function handleClick(event: React.MouseEvent) {
    // The click that follows a completed long-press must not also solo
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      onToggle();
    } else {
      onSolo();
    }
  }

  return (
    <button
      type="button"
      aria-pressed={!isHidden}
      className={cn(
        "flex min-h-11 select-none items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-medium transition-opacity hover:bg-accent",
        isHidden && "opacity-40 line-through",
      )}
      onPointerDown={startPress}
      onPointerUp={cancelPress}
      onPointerLeave={cancelPress}
      onPointerCancel={cancelPress}
      onClick={handleClick}
      onContextMenu={(event) => event.preventDefault()}
    >
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      {name}
    </button>
  );
}

function formatTableValue(value: unknown, currency: Currency): string {
  return typeof value === "number"
    ? formatCurrency(value, currency)
    : "Unavailable";
}

function FxImpactDataTable({
  currency,
  data,
}: Readonly<{ currency: Currency; data: RenderedChartDataPoint[] }>) {
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="cursor-pointer">View currency impact data</summary>
      <div className="mt-2 hidden max-h-80 overflow-auto rounded-md border group-open:block">
        <table className="w-full text-left">
          <caption>Currency impact on net worth over time</caption>
          <thead>
            <tr>
              <th>Date</th>
              <th>Actual net worth</th>
              <th>Net worth at fixed start rates</th>
              <th>Currency impact</th>
            </tr>
          </thead>
          <tbody>
            {data.map((point) => (
              <tr key={String(point.date)}>
                <td>{point.date}</td>
                <td>{formatTableValue(point.actualTotal, currency)}</td>
                <td>{formatTableValue(point.fixedRateTotal, currency)}</td>
                <td>{formatTableValue(point.impact, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function MarketNetWorthDataTable({
  currency,
  data,
  isFiltered,
  seriesNames,
}: Readonly<{
  currency: Currency;
  data: NetWorthDataPoint[];
  isFiltered: boolean;
  seriesNames: string[];
}>) {
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="cursor-pointer">View net worth data</summary>
      <div className="mt-2 hidden max-h-80 overflow-auto rounded-md border group-open:block">
        <table className="w-full text-left">
          <caption>{marketChartLabel(seriesNames.length > 0)}</caption>
          <thead>
            <tr>
              <th>Date</th>
              <th>{isFiltered ? "Selected total" : "Net worth"}</th>
              {!isFiltered && <th>Estimated net worth</th>}
              {seriesNames.map((name) => (
                <th key={name}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((point) => (
              <tr key={point.date}>
                <td>{point.date}</td>
                <td>{formatTableValue(point.total, currency)}</td>
                {!isFiltered && (
                  <td>{formatTableValue(point.estimatedTotal, currency)}</td>
                )}
                {seriesNames.map((name) => (
                  <td key={name}>{formatTableValue(point[name], currency)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function NetWorthDataTable({
  chartData,
  currency,
  fxImpactData,
  householdBaseCurrency,
  isFiltered,
  seriesNames,
  showingFxImpact,
}: Readonly<{
  chartData: NetWorthDataPoint[];
  currency: Currency;
  fxImpactData: RenderedChartDataPoint[];
  householdBaseCurrency: Currency;
  isFiltered: boolean;
  seriesNames: string[];
  showingFxImpact: boolean;
}>) {
  if (showingFxImpact) {
    return (
      <FxImpactDataTable currency={householdBaseCurrency} data={fxImpactData} />
    );
  }
  return (
    <MarketNetWorthDataTable
      currency={currency}
      data={chartData}
      isFiltered={isFiltered}
      seriesNames={seriesNames}
    />
  );
}
