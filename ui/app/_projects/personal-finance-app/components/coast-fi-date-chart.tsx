"use client";

import { addMonths, format, parseISO } from "date-fns";
import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  type CoastFiInputs,
  coastFiRetirementSchedule,
} from "@/app/_projects/personal-finance-app/domain/coastFi";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { FI_PROJECTION_MAX_YEARS } from "../domain/portfolioReconciliation";
import { ageInMonth } from "../domain/profileAge";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";

const CHART_CONFIG = {
  retirementDate: { label: "Earliest retirement", color: "var(--primary)" },
} satisfies ChartConfig;
const DEFAULT_VISIBLE_MONTHS = 30 * 12;

function monthYear(timestamp: number): string {
  return format(new Date(timestamp), "MMM yyyy");
}

function retirementLabel(time: number, birthMonth: string, start: string) {
  const month = monthYear(time);
  if (
    !birthMonth ||
    birthMonth > start.slice(0, 7) ||
    !/^\d{4}-\d{2}$/.test(birthMonth)
  )
    return month;
  const age = ageInMonth(birthMonth, format(new Date(time), "yyyy-MM-dd"));
  return age != null ? `${month} · age ${age}` : month;
}
type Snapshot = { finance: CoastFiInputs; valuationDate: string };
function CoastComparison({
  recorded,
  start,
  retirementDate,
  birthMonth,
}: Readonly<{
  recorded?: Snapshot;
  start: string;
  retirementDate?: string | null;
  birthMonth: string;
}>) {
  const prior = useMemo(
    () =>
      recorded && recorded.valuationDate < start
        ? coastFiRetirementSchedule(
            { ...recorded.finance, projection: [] },
            recorded.valuationDate,
          )[0]?.retirementDate
        : null,
    [recorded, start],
  );
  const describe = (date: string) =>
    retirementLabel(parseISO(date).getTime(), birthMonth, start);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Projected retirement</h4>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-md border border-sky-500/30 bg-sky-500/5 px-3 py-2">
          <p className="text-xs text-muted-foreground">Start coasting today</p>
          <strong>
            {retirementDate ? describe(retirementDate) : "Beyond forecast"}
          </strong>
        </div>
        {prior && recorded && (
          <div className="rounded-md border border-dashed px-3 py-2">
            <p className="text-xs text-muted-foreground">
              If you’d stopped saving at the{" "}
              {monthYear(parseISO(recorded.valuationDate).getTime())} valuation
            </p>
            <strong>{describe(prior)}</strong>
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        These portfolio estimates include locked pensions. Check whether
        accessible funds last until pension access separately.
      </p>
    </div>
  );
}

const gapLabel = `FI target not reached within ${FI_PROJECTION_MAX_YEARS} years`;
function coastWindow(
  schedule: ReturnType<typeof coastFiRetirementSchedule>,
  range: [number, number] | null,
  valuationDate: string,
) {
  const window = planningDateWindow(
    schedule.length,
    range,
    DEFAULT_VISIBLE_MONTHS,
  );
  const [start, end] = window;
  const chartData = schedule.slice(start, end + 1).map((point) => ({
    coastDate: parseISO(point.coastDate).getTime(),
    retirementDate:
      point.retirementDate == null
        ? null
        : parseISO(point.retirementDate).getTime(),
  }));
  const dates = chartData.flatMap(({ retirementDate }) =>
    retirementDate == null ? [] : [retirementDate],
  );
  const opening = parseISO(valuationDate);
  const earliest = dates.length > 0 ? Math.min(...dates) : opening.getTime();
  const latest = Math.max(...dates, addMonths(new Date(earliest), 6).getTime());
  return { window, chartData, dates, earliest, latest };
}

function CoastExplanation() {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>Earliest projected retirement ↑</p>
      <p>
        Save at your current pace until you start coasting, then cover regular
        spending from earnings. Scheduled one-off costs come from the portfolio.
      </p>
    </div>
  );
}

function CoastAxes({
  earliest,
  latest,
}: Readonly<{ earliest: number; latest: number }>) {
  return (
    <>
      {" "}
      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
      <XAxis
        dataKey="coastDate"
        type="number"
        scale="time"
        domain={["dataMin", "dataMax"]}
        tickFormatter={monthYear}
        className="text-xs"
        minTickGap={26}
        label={{
          value: "Start coasting",
          position: "insideBottom",
          offset: -14,
        }}
      />
      <YAxis
        type="number"
        scale="time"
        domain={[earliest, latest]}
        width={78}
        tickFormatter={monthYear}
        className="text-xs"
        tickCount={5}
      />
    </>
  );
}

function CoastPlot({
  plot,
  birthMonth,
  valuationDate,
}: Readonly<{
  plot: ReturnType<typeof coastWindow>;
  birthMonth: string;
  valuationDate: string;
}>) {
  const { chartData, dates, earliest, latest } = plot;
  return (
    <ChartContainer
      config={CHART_CONFIG}
      className="aspect-auto w-full"
      role="img"
      aria-label="Earliest retirement date by coast start date"
    >
      <ResponsiveContainer width="100%" height={260}>
        <LineChart
          accessibilityLayer
          data={chartData}
          margin={{ top: 8, right: 14, left: 0, bottom: 20 }}
        >
          <CoastAxes earliest={earliest} latest={latest} />{" "}
          <ChartTooltip
            filterNull={false}
            content={
              <ChartTooltipContent
                formatHeading={(value) =>
                  `Start coasting ${monthYear(Number(value))}`
                }
                formatValue={(value) =>
                  value == null
                    ? gapLabel
                    : retirementLabel(Number(value), birthMonth, valuationDate)
                }
              />
            }
          />
          <Line
            type="stepAfter"
            dataKey="retirementDate"
            stroke="var(--color-retirementDate)"
            strokeWidth={2}
            dot={dates.length === 1}
            activeDot={{ r: 4 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function MissingCoastInputs() {
  return (
    <p className="text-sm text-muted-foreground">
      Add account balances and a spending baseline or income history to
      calculate Coast FI.
    </p>
  );
}

export function CoastFiDateChart({
  finance,
  valuationDate,
  recorded,
  birthMonth = "",
}: Readonly<Snapshot & { recorded?: Snapshot; birthMonth?: string }>) {
  const [range, setRange] = useState<[number, number] | null>(null);
  const schedule = useMemo(
    () => coastFiRetirementSchedule(finance, valuationDate),
    [finance, valuationDate],
  );
  if (schedule.length === 0) {
    return <MissingCoastInputs />;
  }

  const plot = coastWindow(schedule, range, valuationDate);
  const { dates, chartData, window } = plot;

  if (!dates.length && schedule.length === 1)
    return (
      <p className="text-sm">
        {gapLabel} if you start coasting now. Add a savings projection to
        compare later starts.
      </p>
    );
  const comparison = (
    <CoastComparison
      start={valuationDate}
      recorded={recorded}
      birthMonth={birthMonth}
      retirementDate={schedule[0]?.retirementDate}
    />
  );
  if (schedule.length === 1) return comparison;
  return (
    <div className="min-w-0 space-y-2">
      {comparison}
      <CoastExplanation />
      <CoastPlot
        plot={plot}
        birthMonth={birthMonth}
        valuationDate={valuationDate}
      />
      {dates.length < chartData.length && (
        <p className="text-xs text-muted-foreground">
          Blank periods mean the FI target was not reached within the{" "}
          {FI_PROJECTION_MAX_YEARS}-year projection.
        </p>
      )}
      <PlanningDateRange
        dates={schedule.map(({ coastDate }) => coastDate)}
        range={window}
        onChange={setRange}
        name="Coast FI"
      />
    </div>
  );
}
