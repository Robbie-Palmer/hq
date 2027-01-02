"use client";

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@hq/ui/chart";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

type SeriesChartProps = Readonly<{
  data: Array<{ time: number } & Record<string, number | undefined>>;
  series: ReadonlyArray<{
    id: string;
    label: string;
    color: string;
    dot?: boolean;
    step?: boolean;
    opacity?: number;
  }>;
  label: string;
  fitValues?: boolean;
  stacked?: boolean;
  tooltipHeading?(value: number): string;
  selected?: number;
  timeLabel(value: number): string;
  formatValue(value: number): string;
  formatTooltipValue(value: number): string;
}>;

function includeZero(min: number) {
  return Math.min(0, min);
}

export function PlanningSeriesChart({
  data,
  series,
  label,
  selected,
  timeLabel,
  formatValue,
  formatTooltipValue,
  fitValues = false,
  stacked = false,
  tooltipHeading = timeLabel,
}: SeriesChartProps) {
  if (data.length < (stacked || series.some((s) => s.dot) ? 1 : 2)) return null;
  const Chart = stacked ? BarChart : LineChart;
  return (
    <ChartContainer
      config={Object.fromEntries(
        series.map(({ id, label }) => [id, { label }]),
      )}
      className="aspect-auto min-w-0 w-full"
      role="img"
      aria-label={label}
    >
      <ResponsiveContainer width="100%" height={250}>
        <Chart data={data} margin={{ top: 10, right: 18, left: 0, bottom: 5 }}>
          <CartesianGrid vertical={false} className="stroke-muted" />
          <XAxis
            dataKey="time"
            type={stacked ? "category" : "number"}
            domain={["dataMin", "dataMax"]}
            allowDecimals={false}
            tickFormatter={timeLabel}
            minTickGap={28}
          />
          <YAxis
            width={66}
            tickFormatter={formatValue}
            domain={fitValues ? ["auto", "auto"] : [includeZero, "auto"]}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatHeading={(value) => tooltipHeading(Number(value))}
                formatValue={(value) => formatTooltipValue(Number(value))}
              />
            }
          />
          {referenceLines(selected, fitValues)}
          {stacked ? plotBars(series) : plotLines(series, data)}
        </Chart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function plotLines(
  series: SeriesChartProps["series"],
  data: SeriesChartProps["data"],
) {
  return series.map(({ id, label: name, color, step, dot }) => (
    <Line
      key={id}
      name={name}
      dataKey={id}
      stroke={color}
      strokeWidth={2}
      dot={
        dot ??
        data.some(
          (point, index) =>
            point[id] != null &&
            data[index - 1]?.[id] == null &&
            data[index + 1]?.[id] == null,
        )
      }
      type={step ? "stepAfter" : "linear"}
      isAnimationActive={false}
    />
  ));
}

function referenceLines(selected: number | undefined, fitValues: boolean) {
  return (
    <>
      <ReferenceLine
        y={0}
        stroke="var(--muted-foreground)"
        strokeDasharray="5 4"
        ifOverflow={fitValues ? "discard" : "extendDomain"}
      />
      {selected != null && (
        <ReferenceLine
          x={selected}
          stroke="var(--muted-foreground)"
          strokeDasharray="3 3"
        />
      )}
    </>
  );
}
export const PLANNING_SERIES_COLORS = [
  "#168577",
  "#486bb3",
  "#ae5926",
  "#9957aa",
  "#66732c",
] as const;

export function planningSeriesColor(index: number) {
  return (
    PLANNING_SERIES_COLORS[index % PLANNING_SERIES_COLORS.length] ??
    PLANNING_SERIES_COLORS[0]
  );
}

function plotBars(series: SeriesChartProps["series"]) {
  return series.map(({ id, label, color, opacity }) => (
    <Bar
      key={id}
      name={label}
      dataKey={id}
      fill={color}
      fillOpacity={opacity}
      stackId="total"
      isAnimationActive={false}
    />
  ));
}
