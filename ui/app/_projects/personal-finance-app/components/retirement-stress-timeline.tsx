"use client";

import { format, parseISO } from "date-fns";
import { useId, useMemo, useState } from "react";
import type {
  Currency,
  RetirementProjectionRangeComparison,
  RetirementStressPoint,
} from "@/app/_projects/personal-finance-app/domain";
import {
  formatAccountCurrency,
  formatCurrency,
  formatCurrencyAxisTick,
} from "@/app/_projects/personal-finance-app/lib";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";

const measures = {
  accessibleCapital: "Available withdrawal capital",
  cumulativeShortfall: "Cumulative unfunded spending",
  restrictedPensionCapital: "Pension still restricted",
} as const;
type Measure = keyof typeof measures;
type Trace = {
  label: string;
  timeline: RetirementStressPoint[];
};

function monthLabel(date: string) {
  return format(parseISO(date), "MMM yyyy");
}

function fundingSummary(timeline: RetirementStressPoint[]) {
  const gap = timeline.find((point) => point.cumulativeShortfall > 0);
  if (gap) return `First spending shortfall in ${monthLabel(gap.date)}`;
  const end = timeline.at(-1);
  return end && `Spending covered through ${monthLabel(end.date)}`;
}

function chartData(
  traces: Trace[],
  months: RetirementStressPoint[],
  measure: Measure,
) {
  const series = traces.map(({ label, timeline }, i) => ({
    id: `series${i}`,
    color: planningSeriesColor(i),
    label,
    timeline,
    summary: fundingSummary(timeline),
  }));
  // Keep both axes aligned. A shorter forecast ends without dropping to zero.
  const data = months.map((_, time) => ({
    time,
    ...Object.fromEntries(
      series.map(({ id, timeline }) => [id, timeline[time]?.[measure]]),
    ),
  }));
  return { series, data };
}

function TimelineValues({
  series,
  index,
  measure,
  currency,
}: Readonly<{
  series: ReturnType<typeof chartData>["series"];
  index: number;
  measure: Measure;
  currency: Currency;
}>) {
  return (
    <dl className="divide-y border-y text-sm">
      {series.map(({ id, label, color, summary, timeline }) => {
        const value = timeline[index]?.[measure];
        return (
          <div
            key={id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-2"
          >
            <dt className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: color }}
              />
              {label}
            </dt>
            <dd className="text-right tabular-nums">
              {value == null
                ? "Beyond modelled horizon"
                : formatCurrency(value, currency)}
            </dd>
            <dd className="col-span-2 pl-4 text-xs text-muted-foreground">
              {summary}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function TimelineChart({
  traces,
  months,
  currency,
  title,
  measure,
  index,
}: Readonly<{
  traces: Trace[];
  months: RetirementStressPoint[];
  currency: Currency;
  title: string;
  measure: Measure;
  index: number;
}>) {
  const { data, series } = useMemo(
    () => chartData(traces, months, measure),
    [traces, months, measure],
  );
  const dateLabel = (time: number) => {
    const point = months[Math.round(time)];
    return point ? monthLabel(point.date) : "";
  };
  return (
    <section className="min-w-0 space-y-2" aria-label={title}>
      <h4 className="font-medium">{title}</h4>
      <PlanningSeriesChart
        data={data}
        series={series}
        label={`${title}. ${measures[measure]} in today’s money`}
        timeLabel={dateLabel}
        formatValue={(value) => formatCurrencyAxisTick(value, currency)}
        formatTooltipValue={(value) => formatAccountCurrency(value, currency)}
        selected={index}
      />
      <p className="text-sm text-muted-foreground">
        {measures[measure]} in {dateLabel(index)}
      </p>
      <TimelineValues
        series={series}
        index={index}
        measure={measure}
        currency={currency}
      />
    </section>
  );
}

type TimelineComparison = Pick<
  RetirementProjectionRangeComparison,
  "assumptionComparisons" | "pathComparisons" | "workChangeDate"
>;

function timelineGroups(comparison: TimelineComparison) {
  const assumptions = comparison.assumptionComparisons.map(
    ({ assumption, timeline }) => ({
      label: assumption.name,
      timeline,
    }),
  );
  const choices = comparison.pathComparisons.map(({ path, timeline }) => ({
    label: path.name,
    timeline,
  }));
  const months = assumptions.reduce<RetirementStressPoint[]>(
    (longest, { timeline }) =>
      timeline.length > longest.length ? timeline : longest,
    [],
  );
  return { assumptions, choices, months };
}

function MeasureSelector({
  measure,
  setMeasure,
}: Readonly<{
  measure: Measure;
  setMeasure: (value: Measure) => void;
}>) {
  const group = useId();
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="sr-only">Retirement chart measure</legend>
      {Object.entries(measures).map(([key, label]) => (
        <label
          key={key}
          className="flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm has-checked:bg-muted"
        >
          <input
            type="radio"
            name={group}
            value={key}
            checked={measure === key}
            onChange={() => setMeasure(key as Measure)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

export function RetirementStressTimeline({
  comparison,
  currency,
}: Readonly<{
  comparison: TimelineComparison;
  currency: Currency;
}>) {
  const [month, setMonth] = useState<number | null>(null);
  const [measure, setMeasure] = useState<Measure>("accessibleCapital");
  const { assumptions, choices, months } = useMemo(
    () => timelineGroups(comparison),
    [comparison],
  );
  const { workChangeDate } = comparison;
  const changeIndex = months.findIndex(({ date }) => date >= workChangeDate);
  const last = months.length - 1;
  const defaultIndex = changeIndex < 0 ? last : changeIndex + 12;
  const index = Math.min(month ?? defaultIndex, last);
  const date = months[index]?.date;
  if (!date) return null;
  const chart = { months, currency, measure, index };
  return (
    <section className="space-y-4">
      <div>
        <h3 className="font-semibold">Retirement forecast in today’s money</h3>
        <p className="text-sm text-muted-foreground">
          Compare returns and spending if you stop work, then compare work
          choices under the central assumptions. Each chart adjusts for
          inflation from the projection start.
        </p>
      </div>
      <MeasureSelector measure={measure} setMeasure={setMeasure} />
      <PlanningTimeSlider
        label="Inspect forecast at"
        display={format(parseISO(date), "d MMM yyyy")}
        value={index}
        maximum={last}
        onChange={setMonth}
      />
      <p className="text-sm text-muted-foreground">
        {date < workChangeDate
          ? "Before the work change. All three choices use full pay."
          : `The stop and reduced-work choices change pay from ${format(parseISO(workChangeDate), "d MMM yyyy")}.`}
      </p>
      <div className="grid gap-6 xl:grid-cols-2">
        <TimelineChart
          {...chart}
          traces={assumptions}
          title="Return and spending scenarios"
        />
        <TimelineChart
          {...chart}
          traces={choices}
          title="Retirement work choices"
        />
      </div>
    </section>
  );
}
