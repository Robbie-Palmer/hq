"use client";

import { format, parseISO } from "date-fns";
import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import type {
  AssetAllocationDataPoint,
  AssetType,
} from "@/app/_projects/personal-finance-app/domain";
import {
  ASSET_TYPE_COLORS,
  ASSET_TYPE_LABELS,
} from "@/app/_projects/personal-finance-app/lib";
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
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  type CalendarRange,
  PlanningDateRange,
  selectedDates,
  visibleWindow,
} from "./planning-date-range";

const ASSET_TYPES = [
  "cash",
  "stocks",
  "bonds",
  "reits",
  "crypto",
  "property",
] as const satisfies readonly AssetType[];

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function AssetAllocationHistoryData({
  assetTypes,
  data,
}: Readonly<{
  assetTypes: readonly AssetType[];
  data: readonly AssetAllocationDataPoint[];
}>) {
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="cursor-pointer">View chart data</summary>
      <div className="mt-2 hidden max-h-80 overflow-auto rounded-md border group-open:block">
        <table className="w-full text-left">
          <caption>Percentage of assets by asset type over time</caption>
          <thead>
            <tr>
              <th>Date</th>
              {assetTypes.map((assetType) => (
                <th key={assetType}>{ASSET_TYPE_LABELS[assetType]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((point) => (
              <tr key={point.date}>
                <td>{point.date}</td>
                {assetTypes.map((assetType) => (
                  <td key={assetType}>
                    {formatPercent(point[assetType] ?? 0)}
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

type AllocationProps = Readonly<{
  data: AssetAllocationDataPoint[];
  assetTypes: readonly AssetType[];
}>;
function AllocationPlot({
  data: chartData,
  assetTypes,
  chartConfig,
}: AllocationProps & Readonly<{ chartConfig: ChartConfig }>) {
  return (
    <ChartContainer
      config={chartConfig}
      className="aspect-auto w-full"
      role="img"
      aria-label="Percentage of assets by asset type over time"
    >
      <ResponsiveContainer width="100%" height={320}>
        <LineChart
          data={chartData}
          margin={{ top: 10, right: 20, left: 0, bottom: 5 }}
        >
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis
            dataKey="date"
            className="text-xs"
            minTickGap={24}
            tickFormatter={(date: string) => format(parseISO(date), "MMM yy")}
          />
          <YAxis
            className="text-xs"
            width={42}
            domain={[0, 1]}
            tickFormatter={(value: number) => `${Math.round(value * 100)}%`}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatHeading={String}
                formatValue={(value) => formatPercent(Number(value))}
              />
            }
          />
          <ChartLegend content={<ChartLegendContent />} />
          {assetTypes.map((assetType) => (
            <Line
              key={assetType}
              type="monotone"
              dataKey={assetType}
              name={ASSET_TYPE_LABELS[assetType]}
              stroke={ASSET_TYPE_COLORS[assetType]}
              strokeWidth={2.5}
              dot={chartData.length === 1}
              connectNulls
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}
function AllocationDrift({ data, assetTypes }: AllocationProps) {
  if (data.length < 2) return null;
  const first = data[0];
  const last = data.at(-1);
  return (
    <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
      <p className="w-full text-muted-foreground">
        Change in percentage points
      </p>
      {assetTypes.map((type) => {
        const delta = Number(
          (((last?.[type] ?? 0) - (first?.[type] ?? 0)) * 100).toFixed(1),
        );
        return (
          <span key={type}>
            {ASSET_TYPE_LABELS[type]}{" "}
            <strong className="tabular-nums">
              {delta > 0 ? "+" : ""}
              {delta.toFixed(1)} pp
            </strong>
          </span>
        );
      })}
    </div>
  );
}
export function AssetAllocationHistoryChart({
  data,
}: Readonly<{ data: AssetAllocationDataPoint[] }>) {
  const [range, setRange] = useState<CalendarRange>(null);
  const dates = data.map((point) => point.date);
  const [start, end] = visibleWindow(dates, range);
  const assetTypes = ASSET_TYPES.filter((assetType) =>
    data.some((point) => point[assetType] != null),
  );
  if (data.length === 0 || assetTypes.length === 0) return null;
  const visible = data.slice(start, end + 1);
  const chartData = visible.map((point) => ({
    ...point,
    ...Object.fromEntries(
      assetTypes.map((assetType) => [assetType, point[assetType] ?? 0]),
    ),
  }));

  const chartConfig: ChartConfig = {};
  for (const assetType of assetTypes) {
    chartConfig[assetType] = {
      label: ASSET_TYPE_LABELS[assetType],
      color: ASSET_TYPE_COLORS[assetType],
    };
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Asset Allocation Over Time</CardTitle>
        <CardDescription>
          Percentage of positive net assets by type. Linked mortgages reduce
          property to home equity. Standalone liabilities are excluded.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-2 sm:px-6">
        <AllocationPlot
          data={chartData}
          assetTypes={assetTypes}
          chartConfig={chartConfig}
        />
        <AllocationDrift data={visible} assetTypes={assetTypes} />
        {data.length > 2 && (
          <PlanningDateRange
            name="Asset allocation"
            dates={dates}
            precision="day"
            range={[start, end]}
            onChange={(next) => setRange(selectedDates(dates, next))}
          />
        )}
        <AssetAllocationHistoryData assetTypes={assetTypes} data={visible} />
      </CardContent>
    </Card>
  );
}
