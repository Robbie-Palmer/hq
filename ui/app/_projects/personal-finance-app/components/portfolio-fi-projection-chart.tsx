"use client";

import { format, parseISO } from "date-fns";
import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  type Currency,
  DEFAULT_BASE_CURRENCY,
  type PortfolioFiProjectionPoint,
} from "@/app/_projects/personal-finance-app/domain";
import {
  formatAnnualRate,
  formatCurrency,
  formatCurrencyAxisTick,
} from "@/app/_projects/personal-finance-app/lib";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";

import { PlanningDateRange, planningDateWindow } from "./planning-date-range";

const PROJECTION_COLOR = "hsl(160, 60%, 40%)";
const TARGET_COLOR = "var(--muted-foreground)";
const CHART_CONFIG = {
  projected: {
    label: "Projected financial assets (today's money)",
    color: PROJECTION_COLOR,
  },
  target: { label: "FI target", color: TARGET_COLOR },
} satisfies ChartConfig;

export function PortfolioFiProjectionChart({
  projection,
  mortgagePayoffDate,
  annualSavings,
  expectedRealReturn,
  currency = DEFAULT_BASE_CURRENCY,
}: Readonly<{
  projection: PortfolioFiProjectionPoint[];
  mortgagePayoffDate?: string;
  annualSavings: number;
  expectedRealReturn: number;
  currency?: Currency;
}>) {
  const [range, setRange] = useState<[number, number] | null>(null);
  if (projection.length < 2) return null;
  const [start, end] = planningDateWindow(projection.length, range);
  const chartData = projection.slice(start, end + 1).map((point) => ({
    ...point,
    timestamp: parseISO(point.date).getTime(),
  }));
  const axisValues = projection.flatMap(({ projected, target }) => [
    projected,
    target,
  ]);
  const yDomain: [number, number] = [
    Math.min(0, ...axisValues),
    Math.max(...axisValues),
  ];
  const point = chartData.at(-1);
  if (point == null) return null;

  return (
    <div className="min-w-0 space-y-2">
      <ProjectionSummary
        {...{
          point,
          annualSavings,
          expectedRealReturn,
          currency,
          mortgagePayoffDate,
        }}
      />
      <ProjectionPlot
        {...{ chartData, yDomain, currency, mortgagePayoffDate }}
      />
      <PlanningDateRange
        name="FI projection"
        dates={projection.map(({ date }) => date)}
        range={[start, end]}
        onChange={setRange}
      />
      <ProjectionLegend mortgagePayoffDate={mortgagePayoffDate} />
    </div>
  );
}

type ProjectionLabels = { currency: Currency; mortgagePayoffDate?: string };
function ProjectionSummary({
  point,
  annualSavings,
  expectedRealReturn,
  currency,
  mortgagePayoffDate,
}: Readonly<
  ProjectionLabels & {
    point: PortfolioFiProjectionPoint;
    annualSavings: number;
    expectedRealReturn: number;
  }
>) {
  return (
    <>
      {" "}
      <div>
        <h3 className="text-sm font-medium">Portfolio FI projection</h3>
        <p className="text-xs text-muted-foreground">
          In today&apos;s money, using{" "}
          {formatCurrency(Math.round(annualSavings), currency)}
          /yr estimated saving at the start and an expected real portfolio
          return of {formatAnnualRate(expectedRealReturn)}/yr.
        </p>
        {mortgagePayoffDate && (
          <p className="text-xs text-muted-foreground">
            Mortgage payoff is scheduled for{" "}
            {format(parseISO(mortgagePayoffDate), "MMM yyyy")}. The target falls
            as payments come off the schedule. Projected assets assume you keep
            saving through the period shown.
          </p>
        )}
      </div>
      <p className="text-sm tabular-nums">
        {format(parseISO(point.date), "MMM yyyy")} projects{" "}
        {formatCurrency(Math.round(point.projected), currency)} in financial
        assets against a {formatCurrency(Math.round(point.target), currency)}{" "}
        target.
      </p>
    </>
  );
}

function ProjectionLegend({
  mortgagePayoffDate,
}: Readonly<{ mortgagePayoffDate?: string }>) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: PROJECTION_COLOR }}
        />
        <span>Projected financial assets</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="w-3 border-t border-dashed border-muted-foreground"
        />
        <span>FI target</span>
      </span>
      {mortgagePayoffDate && (
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-3 border-l border-dotted border-muted-foreground"
          />
          <span>Scheduled mortgage payoff</span>
        </span>
      )}
    </div>
  );
}

type ProjectionAxesProps = { currency: Currency; yDomain: [number, number] };
function ProjectionAxes({ currency, yDomain }: Readonly<ProjectionAxesProps>) {
  return (
    <>
      {" "}
      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
      <XAxis
        dataKey="timestamp"
        type="number"
        scale="time"
        domain={["dataMin", "dataMax"]}
        className="text-xs"
        minTickGap={24}
        tickFormatter={(timestamp: number) =>
          format(new Date(timestamp), "MMM yyyy")
        }
      />
      <YAxis
        domain={yDomain}
        className="text-xs"
        width={52}
        tickFormatter={(value: number) =>
          formatCurrencyAxisTick(value, currency)
        }
      />
    </>
  );
}

function ProjectionLines() {
  return (
    <>
      {" "}
      <Line
        type="monotone"
        dataKey="projected"
        stroke={PROJECTION_COLOR}
        strokeWidth={2.5}
        dot={false}
        isAnimationActive={false}
      />
      <Line
        type="linear"
        dataKey="target"
        stroke={TARGET_COLOR}
        strokeDasharray="6 4"
        strokeWidth={2}
        dot={false}
        isAnimationActive={false}
      />
    </>
  );
}

function ProjectionPlot({
  chartData,
  yDomain,
  currency,
  mortgagePayoffDate,
}: Readonly<
  ProjectionAxesProps &
    ProjectionLabels & {
      chartData: Array<PortfolioFiProjectionPoint & { timestamp: number }>;
    }
>) {
  return (
    <ChartContainer
      config={CHART_CONFIG}
      className="aspect-auto w-full"
      role="img"
      aria-label="Projected financial assets against the financial independence target"
    >
      <ResponsiveContainer width="100%" height={280}>
        <LineChart
          data={chartData}
          margin={{ top: 10, right: 18, left: 0, bottom: 5 }}
        >
          <ProjectionAxes currency={currency} yDomain={yDomain} />{" "}
          {mortgagePayoffDate && (
            <ReferenceLine
              x={parseISO(mortgagePayoffDate).getTime()}
              stroke={TARGET_COLOR}
              strokeDasharray="2 3"
            />
          )}
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatHeading={(label) =>
                  format(new Date(Number(label)), "MMM yyyy")
                }
                formatValue={(value) => formatCurrency(Number(value), currency)}
              />
            }
          />
          <ProjectionLines />{" "}
        </LineChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}
