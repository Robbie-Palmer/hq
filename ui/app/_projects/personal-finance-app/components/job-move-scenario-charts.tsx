"use client";

import { format, parseISO } from "date-fns";
import { type ReactNode, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import type {
  Currency,
  JobMoveScenarioComparison,
} from "@/app/_projects/personal-finance-app/domain";
import { formatCurrency } from "@/app/_projects/personal-finance-app/lib";
import { Button } from "@/components/ui/button";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@/components/ui/chart";
import {
  DEFAULT_SHORTFALL_BORROWING_RATE,
  JOB_FORECAST_DEFAULT_MONTHS,
} from "../domain/jobMoveScenario";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";

const BASELINE_COLOR = "hsl(263, 24%, 68%)";
const SCENARIO_COLOR = "hsl(160, 84%, 39%)";
const CASH_COLOR = "hsl(199, 89%, 48%)";
const LIQUID_COLOR = "hsl(160, 84%, 39%)";
const ILLIQUID_COLOR = "hsl(263, 70%, 58%)";
const UNFUNDED_COLOR = "hsl(0, 72%, 51%)";
const NET_WORTH_GAIN_COLOR = "hsl(221, 83%, 53%)";
const MILESTONE_COLOR = "hsl(38, 92%, 50%)";
const FI_TARGET_COLOR = "hsl(216, 12%, 60%)";

const FI_CHART_CONFIG = {
  baseline: { label: "Current path", color: BASELINE_COLOR },
  scenario: { label: "Job scenario", color: SCENARIO_COLOR },
  target: { label: "FI target", color: FI_TARGET_COLOR },
} satisfies ChartConfig;

const DRAWDOWN_CHART_CONFIG = {
  cash: { label: "Cash reserves used", color: CASH_COLOR },
  liquid: { label: "Liquid assets sold", color: LIQUID_COLOR },
  illiquid: { label: "Illiquid assets used", color: ILLIQUID_COLOR },
  unfunded: { label: "Borrowing needed", color: UNFUNDED_COLOR },
} satisfies ChartConfig;

const GROWTH_CHART_CONFIG = {
  liquidGain: { label: "Additional liquid assets", color: LIQUID_COLOR },
  netWorthGain: { label: "Additional net worth", color: NET_WORTH_GAIN_COLOR },
} satisfies ChartConfig;

type FiChartPoint = {
  date: string;
  baseline: number;
  scenario: number;
  netWorth?: number;
  scenarioDebt?: number;
  baselineDebt?: number;
  mortgageFreeTarget?: number;
  target: number | null;
};
type DrawdownPoint = {
  date: string;
  cash: number;
  liquid: number;
  illiquid: number;
  unfunded: number;
};
type GrowthPoint = {
  date: string;
  liquidGain: number;
  netWorthGain: number;
};
type ChartWindow = "retirement" | "financial" | "wealth" | [number, number];

function compactCurrency(currency: Currency) {
  return (value: number) =>
    new Intl.NumberFormat("en-GB", {
      notation: "compact",
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(value);
}

function fiChartData(
  comparison: JobMoveScenarioComparison,
  showNetWorth: boolean,
): FiChartPoint[] {
  return comparison.timeline.map((point) => ({
    date: point.date,
    baseline:
      point.baseline.fiCapital ??
      point.baseline.accessibleRetirementCapital +
        point.baseline.pensionCapital,
    scenario:
      point.scenario.fiCapital ??
      point.scenario.accessibleRetirementCapital +
        point.scenario.pensionCapital,
    netWorth: showNetWorth ? point.scenario.totalBalance : undefined,
    target: point.fiTarget ?? comparison.financialIndependenceTarget,
    mortgageFreeTarget: comparison.mortgageFreeTarget,
    baselineDebt: point.baseline.shortfallDebt,
    scenarioDebt: point.scenario.shortfallDebt,
  }));
}

function drawdownChartData(
  comparison: JobMoveScenarioComparison,
): DrawdownPoint[] {
  const cumulative = { cash: 0, liquid: 0, illiquid: 0, unfunded: 0 };
  const first = comparison.timeline[0]?.date;
  const last = comparison.timeline.at(-1)?.date;
  const all = comparison.forecast?.timeline ?? comparison.timeline;
  return all.flatMap((point) => {
    if (!first || !last || point.date > last) return [];
    const monthly = point.scenario.spendingDrawdown;
    cumulative.cash += monthly.cash;
    cumulative.liquid += monthly.liquid;
    cumulative.illiquid += monthly.illiquid;
    cumulative.unfunded += monthly.unfunded;
    return point.date < first ? [] : [{ date: point.date, ...cumulative }];
  });
}

function growthChartData(comparison: JobMoveScenarioComparison): GrowthPoint[] {
  return comparison.timeline.map((point) => ({
    date: point.date,
    liquidGain: point.scenario.liquidBalance - point.baseline.liquidBalance,
    netWorthGain: point.scenario.totalBalance - point.baseline.totalBalance,
  }));
}

type TooltipItem<T> = {
  color?: string;
  dataKey?: string | number;
  payload?: T;
  value?: number | string;
};

function ForecastTooltip({
  active,
  currency,
  scenarioLabel,
  payload,
}: Readonly<{
  active?: boolean;
  currency: Currency;
  scenarioLabel: string;
  payload?: Array<TooltipItem<FiChartPoint>>;
}>) {
  const point = payload?.find((item) => item.payload != null)?.payload;
  if (!active || point == null) return null;
  const rows: [string, number, boolean?][] = [];
  for (const [label, net, debt] of [
    ["Current path", point.baseline, point.baselineDebt],
    [scenarioLabel, point.scenario, point.scenarioDebt],
  ] as const) {
    rows.push([label, net]);
    if (debt && debt >= 0.005) rows.push(["Borrowing deducted", -debt, true]);
  }
  if (point.netWorth != null) rows.push(["Job loss net worth", point.netWorth]);
  if (point.target != null) {
    rows.push(["FI target", point.target]);
    if (point.mortgageFreeTarget != null) {
      rows.push(
        ["Long-term spending", point.mortgageFreeTarget, true],
        ["Remaining payments", point.target - point.mortgageFreeTarget, true],
      );
    }
  }
  return (
    <div className="grid min-w-52 gap-1.5 rounded-lg border bg-background px-3 py-2 text-xs shadow-xl">
      <p className="font-medium">{format(parseISO(point.date), "MMM yyyy")}</p>
      {rows.map(([label, value, detail], i) => (
        <p
          key={`${i}-${label}`}
          className={`flex justify-between gap-4 ${detail ? "pl-2 text-muted-foreground" : ""}`}
        >
          <span>{label}</span>
          <span className="font-mono">
            {formatCurrency(Math.round(value), currency)}
          </span>
        </p>
      ))}
    </div>
  );
}

function DrawdownTooltip({
  active,
  currency,
  payload,
}: Readonly<{
  active?: boolean;
  currency: Currency;
  payload?: Array<TooltipItem<DrawdownPoint>>;
}>) {
  const point = payload?.find((item) => item.payload != null)?.payload;
  if (!active || point == null) return null;
  const rows = [
    ["Cash reserves used", point.cash],
    ["Liquid assets sold", point.liquid],
    ["Illiquid assets used", point.illiquid],
    ["Borrowing needed", point.unfunded],
  ] as const;
  return (
    <div className="grid min-w-56 gap-1.5 rounded-lg border bg-background px-3 py-2 text-xs shadow-xl">
      <p className="font-medium">{format(parseISO(point.date), "MMM yyyy")}</p>
      {rows.map(([label, amount]) => (
        <p key={label} className="flex justify-between gap-4">
          <span>{label}</span>
          <span className="font-mono">
            {formatCurrency(Math.round(amount), currency)}
          </span>
        </p>
      ))}
    </div>
  );
}

function GrowthTooltip({
  active,
  currency,
  payload,
}: Readonly<{
  active?: boolean;
  currency: Currency;
  payload?: Array<TooltipItem<GrowthPoint>>;
}>) {
  const point = payload?.find((item) => item.payload != null)?.payload;
  if (!active || point == null) return null;
  const rows = [
    ["Additional liquid assets", point.liquidGain],
    ["Additional net worth", point.netWorthGain],
  ] as const;
  return (
    <div className="grid min-w-56 gap-1.5 rounded-lg border bg-background px-3 py-2 text-xs shadow-xl">
      <p className="font-medium">{format(parseISO(point.date), "MMM yyyy")}</p>
      {rows.map(([label, amount]) => (
        <p key={label} className="flex justify-between gap-4">
          <span>{label}</span>
          <span className="font-mono">
            {formatCurrency(Math.round(amount), currency)}
          </span>
        </p>
      ))}
    </div>
  );
}

function MilestoneLines({
  milestones,
  timeline,
}: Readonly<{
  milestones: JobMoveScenarioComparison["milestones"];
  timeline: JobMoveScenarioComparison["timeline"];
}>) {
  const chartDates = timeline.map(({ date }) => date);
  const labelsByDate = new Map<string, number[]>();
  milestones.forEach((milestone, index) => {
    const chartDate =
      chartDates.find((date) => date >= milestone.date) ?? chartDates.at(-1);
    if (chartDate == null) return;
    labelsByDate.set(chartDate, [
      ...(labelsByDate.get(chartDate) ?? []),
      index + 1,
    ]);
  });
  return Array.from(labelsByDate, ([date, labels]) => (
    <ReferenceLine
      key={date}
      x={date}
      stroke={MILESTONE_COLOR}
      strokeDasharray="4 4"
      label={{
        value: labels.join(", "),
        position: "insideTopLeft",
        fill: MILESTONE_COLOR,
        fontSize: 11,
        fontWeight: 600,
      }}
    />
  ));
}

function DrawdownChart({
  comparison,
  currency,
}: Readonly<{
  comparison: JobMoveScenarioComparison;
  currency: Currency;
}>) {
  return (
    <ChartContainer
      config={DRAWDOWN_CHART_CONFIG}
      className="h-64 w-full"
      role="img"
      aria-label="Cumulative scenario drawdown by funding source"
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={drawdownChartData(comparison)}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis
            dataKey="date"
            interval="preserveStartEnd"
            minTickGap={32}
            padding={{ left: 8, right: 8 }}
            tickFormatter={(date: string) => format(parseISO(date), "MMM yy")}
          />
          <YAxis width={64} tickFormatter={compactCurrency(currency)} />
          <MilestoneLines
            milestones={comparison.milestones}
            timeline={comparison.timeline}
          />
          <ChartTooltip content={<DrawdownTooltip currency={currency} />} />
          <DrawdownAreas />
        </AreaChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function DrawdownAreas() {
  const areas = [
    ["cash", CASH_COLOR],
    ["liquid", LIQUID_COLOR],
    ["illiquid", ILLIQUID_COLOR],
    ["unfunded", UNFUNDED_COLOR],
  ] as const;
  return areas.map(([dataKey, color]) => (
    <Area
      key={dataKey}
      type="monotone"
      dataKey={dataKey}
      stackId="drawdown"
      stroke={color}
      fill={color}
      fillOpacity={0.55}
      isAnimationActive={false}
    />
  ));
}

function GrowthChart({
  comparison,
  currency,
}: Readonly<{
  comparison: JobMoveScenarioComparison;
  currency: Currency;
}>) {
  return (
    <ChartContainer
      config={GROWTH_CHART_CONFIG}
      className="h-64 w-full"
      role="img"
      aria-label="Additional assets created by the job scenario"
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={growthChartData(comparison)}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis
            dataKey="date"
            interval="preserveStartEnd"
            minTickGap={32}
            padding={{ left: 8, right: 8 }}
            tickFormatter={(date: string) => format(parseISO(date), "MMM yy")}
          />
          <YAxis width={64} tickFormatter={compactCurrency(currency)} />
          <ReferenceLine y={0} stroke={BASELINE_COLOR} />
          <MilestoneLines
            milestones={comparison.milestones}
            timeline={comparison.timeline}
          />
          <ChartTooltip content={<GrowthTooltip currency={currency} />} />
          <Line
            type="monotone"
            dataKey="liquidGain"
            stroke={LIQUID_COLOR}
            strokeWidth={2.5}
            dot={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="netWorthGain"
            stroke={NET_WORTH_GAIN_COLOR}
            strokeWidth={2.5}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function FiReferenceLines({
  data,
  showNetWorth,
}: Readonly<{ data: ReturnType<typeof fiChartData>; showNetWorth: boolean }>) {
  return (
    <>
      {" "}
      {data.some((p) => p.scenario <= 0 || p.baseline <= 0) && (
        <ReferenceLine y={0} stroke="var(--muted-foreground)" />
      )}
      {showNetWorth && (
        <Line
          dataKey="netWorth"
          stroke={CASH_COLOR}
          strokeDasharray="5 3"
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
        />
      )}
    </>
  );
}

function FiPathLines() {
  return (
    <>
      {" "}
      <Line
        type="monotone"
        dataKey="baseline"
        stroke={BASELINE_COLOR}
        strokeWidth={2}
        dot={false}
        isAnimationActive={false}
      />
      <Line
        type="monotone"
        dataKey="scenario"
        stroke={SCENARIO_COLOR}
        strokeWidth={2.5}
        dot={false}
        isAnimationActive={false}
      />
    </>
  );
}

function FiChart({
  showNetWorth,
  comparison,
  currency,
}: Readonly<{
  comparison: JobMoveScenarioComparison;
  currency: Currency;
  showNetWorth: boolean;
}>) {
  const data = fiChartData(comparison, showNetWorth);
  return (
    <ChartContainer
      config={FI_CHART_CONFIG}
      className="h-64 w-full"
      role="img"
      aria-label={`Net financial assets and the FI target, current path versus ${comparison.scenarioLabel ?? "job scenario"}`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data}>
          <FiReferenceLines data={data} showNetWorth={showNetWorth} />
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis
            dataKey="date"
            interval="preserveStartEnd"
            minTickGap={32}
            padding={{ left: 8, right: 8 }}
            tickFormatter={(date: string) => format(parseISO(date), "MMM yy")}
          />
          <YAxis width={64} tickFormatter={compactCurrency(currency)} />
          {comparison.financialIndependenceTarget != null && (
            <Line
              dataKey="target"
              stroke={FI_TARGET_COLOR}
              strokeDasharray="4 4"
              dot={false}
              isAnimationActive={false}
            />
          )}
          <MilestoneLines
            milestones={comparison.milestones}
            timeline={comparison.timeline}
          />
          <ChartTooltip
            content={
              <ForecastTooltip
                currency={currency}
                scenarioLabel={comparison.scenarioLabel ?? "Job scenario"}
              />
            }
          />
          <FiPathLines />
        </LineChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function ChartLegend({
  items,
}: Readonly<{ items: ReadonlyArray<readonly [string, string]> }>) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
      {items.map(([label, color]) => (
        <div key={label} className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="h-0.5 w-5"
            style={{ backgroundColor: color }}
          />
          {label}
        </div>
      ))}
    </div>
  );
}

function MilestoneList({
  milestones,
}: Readonly<{ milestones: JobMoveScenarioComparison["milestones"] }>) {
  if (milestones.length === 0) return null;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <h5 className="text-sm font-medium">Forecast milestones</h5>
      <div className="grid gap-3 sm:grid-cols-2">
        {milestones.map((milestone, index) => (
          <div
            key={`${milestone.kind}:${milestone.date}`}
            className="flex gap-2 text-xs"
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-medium text-amber-700 dark:text-amber-300">
              {index + 1}
            </span>
            <div>
              <p className="font-medium">
                {format(parseISO(milestone.date), "MMM yyyy")} ·{" "}
                {milestone.label}
              </p>
              <p className="text-muted-foreground">{milestone.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ForecastPanel({
  children,
  description,
  legend,
  title,
}: Readonly<{
  children: ReactNode;
  description: string;
  legend: ReadonlyArray<readonly [string, string]>;
  title: string;
}>) {
  return (
    <div className="min-w-0 space-y-2">
      <div>
        <h5 className="text-sm font-medium">{title}</h5>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {legend.length > 0 && <ChartLegend items={legend} />}
      {children}
    </div>
  );
}

function ScenarioChangePanel({
  comparison,
  currency,
}: Readonly<{
  comparison: JobMoveScenarioComparison;
  currency: Currency;
}>) {
  const hasDrawdown = (
    comparison.forecast?.timeline ?? comparison.timeline
  ).some(({ scenario }) =>
    Object.values(scenario.spendingDrawdown).some((amount) => amount > 0),
  );
  const legend = hasDrawdown
    ? ([
        ["Cash reserves used", CASH_COLOR],
        ["Liquid assets sold", LIQUID_COLOR],
        ["Illiquid assets used", ILLIQUID_COLOR],
        ["Borrowing needed", UNFUNDED_COLOR],
        ["Milestone", MILESTONE_COLOR],
      ] as const)
    : ([
        ["Additional liquid assets", LIQUID_COLOR],
        ["Additional net worth", NET_WORTH_GAIN_COLOR],
        ["Milestone", MILESTONE_COLOR],
      ] as const);
  return (
    <ForecastPanel
      title={
        hasDrawdown
          ? "Drawdown funding over time"
          : "Asset growth from the move"
      }
      description={
        hasDrawdown
          ? "Cumulative spending by funding source. Borrowing here excludes interest."
          : "Shows the additional liquid assets and net worth created versus staying on the current path."
      }
      legend={legend}
    >
      {hasDrawdown ? (
        <DrawdownChart comparison={comparison} currency={currency} />
      ) : (
        <GrowthChart comparison={comparison} currency={currency} />
      )}
    </ForecastPanel>
  );
}

function jobWindow(comparison: JobMoveScenarioComparison, choice: ChartWindow) {
  const { timeline, milestones } = comparison.forecast ?? comparison;
  const dates = timeline.map((p) => p.date);
  const retirement = comparison.fiComparison?.retirementDate;
  const retirementIndex = retirement
    ? dates.findIndex((d) => d.slice(0, 7) >= retirement.slice(0, 7))
    : -1;
  const stops = {
    retirement:
      retirementIndex >= 0
        ? retirementIndex
        : Math.min(JOB_FORECAST_DEFAULT_MONTHS, dates.length - 1),
    financial: timeline.findIndex(
      (p) => (p.scenario.fiCapital ?? Infinity) <= 0,
    ),
    wealth: timeline.findIndex((p) => p.scenario.totalBalance <= 0),
  };
  const selected = Array.isArray(choice) ? null : stops[choice];
  const endIndex =
    selected == null || selected < 0 ? stops.retirement : selected;
  const range = planningDateWindow(
    dates.length,
    Array.isArray(choice) ? choice : null,
    Math.max(1, endIndex),
  );
  const [start, end] = range;
  const first = start === 0 ? "" : (dates[start] ?? "");
  const last = dates[end] ?? "";
  return {
    dates,
    range,
    stops,
    retirement: retirementIndex >= 0,
    showNetWorth: choice === "wealth" && stops.wealth >= 0,
    visible: {
      ...comparison,
      timeline: timeline.slice(start, end + 1),
      milestones: milestones.filter((m) => m.date >= first && m.date <= last),
    },
  };
}

function JobLossStops({
  stops,
  month,
  last,
  choice,
  setChoice,
}: Readonly<{
  stops: ReturnType<typeof jobWindow>["stops"];
  month: (index: number) => string;
  last: number;
  choice: ChartWindow;
  setChoice(value: ChartWindow): void;
}>) {
  return (
    <>
      {" "}
      {(["financial", "wealth"] as const).map((key) => {
        const index = stops[key];
        const label =
          key === "financial" ? "Zero financial assets" : "Zero net worth";
        return index < 0 ? (
          <span key={key} className="text-muted-foreground">
            {label} not reached by {month(last)}
          </span>
        ) : (
          <Button
            type="button"
            key={key}
            size="sm"
            variant="outline"
            aria-pressed={choice === key}
            onClick={() => setChoice(key)}
          >
            {label} · {month(index)}
          </Button>
        );
      })}
    </>
  );
}

function JobRange({
  window,
  choice,
  setChoice,
}: Readonly<{
  window: ReturnType<typeof jobWindow>;
  choice: ChartWindow;
  setChoice(value: ChartWindow): void;
}>) {
  const { dates, range, stops, retirement, visible } = window;
  if (dates.length < 2) return null;
  const showDefault =
    retirement || dates.length - 1 > JOB_FORECAST_DEFAULT_MONTHS;
  const month = (i: number) => format(parseISO(dates[i] ?? ""), "MMM yyyy");
  return (
    <div className="space-y-2">
      <PlanningDateRange
        dates={dates}
        range={range}
        onChange={(r) => setChoice(r ?? "retirement")}
        name="Job forecast"
      />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {(showDefault || visible.jobLoss) && (
          <span className="text-muted-foreground">Show through</span>
        )}
        {showDefault && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-pressed={choice === "retirement"}
            onClick={() => setChoice("retirement")}
          >
            {retirement
              ? "Retirement"
              : `${JOB_FORECAST_DEFAULT_MONTHS / 12} years`}{" "}
            · {month(stops.retirement)}
          </Button>
        )}
        {visible.jobLoss && (
          <JobLossStops
            stops={stops}
            month={month}
            last={dates.length - 1}
            choice={choice}
            setChoice={setChoice}
          />
        )}
      </div>
      {visible.jobLoss && (
        <p className="text-xs text-muted-foreground">
          First month at or below zero after job loss. Financial assets include
          locked pensions and deduct debt. Net worth also includes home equity.
        </p>
      )}
    </div>
  );
}

type JobChartProps = Readonly<{
  onBorrowingRateChange?(value: number): void;
  comparison: JobMoveScenarioComparison;
  currency: Currency;
}>;

function BorrowingSummary({
  comparison,
  currency,
  onBorrowingRateChange,
}: JobChartProps) {
  const end = comparison.timeline.at(-1);
  const hasDebt =
    (end?.scenario.shortfallDebt ?? 0) >= 0.005 ||
    (end?.baseline.shortfallDebt ?? 0) >= 0.005;
  if (!end || !hasDebt) return null;
  const ratePercent = Number(
    (
      (comparison.shortfallBorrowingRate ?? DEFAULT_SHORTFALL_BORROWING_RATE) *
      100
    ).toFixed(1),
  );
  return (
    <div className="space-y-1 rounded-md bg-muted/40 px-3 py-2 text-xs">
      <p className="font-medium">
        Extra debt including interest by{" "}
        {format(parseISO(end.date), "MMM yyyy")}
      </p>
      <p className="tabular-nums">
        Current path {formatCurrency(end.baseline.shortfallDebt ?? 0, currency)}{" "}
        · {comparison.scenarioLabel ?? "Job scenario"}{" "}
        {formatCurrency(end.scenario.shortfallDebt ?? 0, currency)}
      </p>
      {onBorrowingRateChange && (
        <label className="flex flex-wrap items-center gap-2 py-1">
          <span>Annual borrowing rate</span>
          <input
            type="range"
            aria-label="Annual borrowing rate"
            min={0}
            max={30}
            step={0.5}
            value={ratePercent}
            aria-valuetext={`${ratePercent}%`}
            onChange={(e) =>
              onBorrowingRateChange(Number(e.target.value) / 100)
            }
            className="min-w-24 flex-1"
          />
          <span className="w-11 text-right tabular-nums">{ratePercent}%</span>
        </label>
      )}
      <p className="text-muted-foreground">
        Assumes credit is available at {ratePercent}% a year before inflation,
        compounded monthly with no repayments. Both paths deduct the debt in
        today’s money.
      </p>
    </div>
  );
}

function fiPathDescription(
  comparison: JobMoveScenarioComparison,
  currency: Currency,
) {
  if (comparison.financialIndependenceTarget == null)
    return "Shows net financial assets over time. Set an FI target to add the target line.";
  if (comparison.mortgageFreeTarget == null)
    return "Net financial assets compared with the FI target in today’s money.";
  return `The FI target falls as each mortgage payment drops out. After payoff it stays at ${formatCurrency(Math.round(comparison.mortgageFreeTarget), currency)} in today’s money.`;
}

export function JobMoveScenarioCharts({
  comparison,
  currency,
  onBorrowingRateChange,
}: JobChartProps) {
  const [choice, setChoice] = useState<ChartWindow>("retirement");
  const window = jobWindow(comparison, choice);
  const visibleComparison = window.visible;
  return (
    <div className="space-y-5">
      <JobRange window={window} choice={choice} setChoice={setChoice} />
      <div className="grid gap-5 lg:grid-cols-2">
        <ScenarioChangePanel
          comparison={visibleComparison}
          currency={currency}
        />
        <ForecastPanel
          title="FI path over time"
          description={fiPathDescription(comparison, currency)}
          legend={[
            ["Current path", BASELINE_COLOR],
            [comparison.scenarioLabel ?? "Job scenario", SCENARIO_COLOR],
            ...(window.showNetWorth
              ? ([["Job loss net worth", CASH_COLOR]] as const)
              : []),
            ...(comparison.financialIndependenceTarget == null
              ? []
              : ([["FI target", FI_TARGET_COLOR]] as const)),
            ["Milestone", MILESTONE_COLOR],
          ]}
        >
          <FiChart
            comparison={visibleComparison}
            currency={currency}
            showNetWorth={window.showNetWorth}
          />
          <p className="text-xs text-muted-foreground">
            Both paths include pensions, even while locked. Home equity counts
            toward net worth but stays out of this FI calculation.
          </p>
          <BorrowingSummary
            comparison={visibleComparison}
            currency={currency}
            onBorrowingRateChange={onBorrowingRateChange}
          />
        </ForecastPanel>
      </div>
      <MilestoneList milestones={visibleComparison.milestones} />
    </div>
  );
}
