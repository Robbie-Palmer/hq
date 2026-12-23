"use client";

import { format, parseISO } from "date-fns";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Currency } from "../domain";
import { lifetimeTimeline } from "../domain/lifetime";
import {
  formatAccountCurrency,
  formatCurrency,
  formatCurrencyAxisTick,
} from "../lib";
import { LifetimeFunding, LifetimeFundingOptions } from "./lifetime-funding";
import { LifetimeStatement } from "./lifetime-statement";
import {
  type CalendarRange,
  PlanningDateRange,
  selectedDates,
  visibleWindow,
} from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";

const series = (
  [
    ["accessible", "Available after tax and fees"],
    ["pension", "Locked pension"],
    ["property", "Property value"],
    ["debt", "Debt"],
    ["other", "Other restricted assets"],
  ] as const
).map(([id, label], i) => ({ id, label, color: planningSeriesColor(i) }));

type Timeline = ReturnType<typeof lifetimeTimeline>;

function BalanceChart({
  timeline,
  values,
  currency,
  range,
  index,
}: Readonly<{
  timeline: Timeline;
  values: Timeline["data"][number];
  currency: Currency;
  range: [number, number];
  index: number;
}>) {
  const { data, dates } = timeline;
  const visible = series.filter(
    ({ id }) => id === "accessible" || data.some((row) => row[id] !== 0),
  );
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none">
        {visible.map(({ id, label, color }) => (
          <div
            key={id}
            className="border-l-2 pl-2"
            style={{ borderColor: color }}
          >
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-semibold tabular-nums">
              {formatCurrency(values[id], currency)}
            </dd>
          </div>
        ))}
      </dl>
      <PlanningSeriesChart
        data={data.slice(range[0], range[1] + 1)}
        series={visible}
        label="Lifetime balances in today’s money"
        selected={index}
        timeLabel={(i) =>
          dates[i] ? format(parseISO(dates[i]), "MMM yyyy") : ""
        }
        formatValue={(n) => formatCurrencyAxisTick(n, currency)}
        formatTooltipValue={(n) => formatAccountCurrency(n, currency)}
      />
    </>
  );
}

function Milestones({
  events,
  jump,
}: Readonly<{ events: Timeline["events"]; jump: (date: string) => void }>) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Jump to the first statement on or after each event.
      </p>
      <div className="flex flex-wrap gap-2">
        {events.map(([date, labels]) => (
          <Button
            variant="outline"
            size="sm"
            type="button"
            className="h-auto whitespace-normal py-1.5 text-left"
            key={date}
            onClick={() => jump(date)}
          >
            {format(parseISO(date), "d MMM yyyy")} · {labels.join(", ")}
          </Button>
        ))}
      </div>
    </div>
  );
}
type LifetimeProps = Readonly<{
  comparison: Parameters<typeof lifetimeTimeline>[0];
  currency: Currency;
}>;

function useStatementSelection(timeline: Timeline) {
  const [window, setWindow] = useState<CalendarRange>(null);
  const [selected, setSelected] = useState<string>();
  const { dates, stop } = timeline;
  const range = visibleWindow(dates, window);
  const [start, end] = range;
  const target = selected ? dates.findIndex((d) => d >= selected) : stop;
  const index = target < 0 ? end : Math.min(end, Math.max(start, target));
  function jump(date: string) {
    setWindow(null);
    setSelected(date);
  }
  return { index, range, setWindow, setSelected, jump };
}

function LifetimeExplorer({ comparison, currency }: LifetimeProps) {
  const timeline = useMemo(() => lifetimeTimeline(comparison), [comparison]);
  const { dates, stop, events } = timeline;
  const { index, range, setWindow, setSelected, jump } =
    useStatementSelection(timeline);
  const [start, end] = range;
  const { assumption, forecast } = comparison.centralForecast;
  const point = forecast.points[index];
  const values = timeline.data[index];
  if (!point || !values)
    return <output>Balances are unavailable for this statement.</output>;
  return (
    <div className="min-w-0 space-y-3">
      <div>
        <p className="text-muted-foreground">
          {assumption.name} assumptions · Stop work on{" "}
          {format(parseISO(comparison.workChangeDate), "d MMM yyyy")}. The
          summary and chart use today’s money. Available balances are after tax
          and fees. Select a date to inspect the statement.
        </p>
        {stop < 0 && <p>The planned stop falls after the last statement.</p>}
      </div>
      <LifetimeFunding timeline={timeline} currency={currency} jump={jump} />
      <LifetimeFundingOptions timeline={timeline} currency={currency} />
      <BalanceChart
        timeline={timeline}
        values={values}
        currency={currency}
        range={range}
        index={index}
      />
      <PlanningDateRange
        dates={dates}
        range={range}
        onChange={(next) => setWindow(selectedDates(dates, next))}
        name="Lifetime forecast"
      />
      <Milestones events={events} jump={jump} />
      <PlanningTimeSlider
        label="Inspect household month"
        display={format(parseISO(point.date), "d MMM yyyy")}
        minimum={start}
        maximum={end}
        value={index}
        onChange={(i) => setSelected(dates[i])}
      />
      <LifetimeStatement
        forecast={forecast}
        point={point}
        index={index}
        currency={currency}
      />
    </div>
  );
}

export function LifetimeTimeline(props: LifetimeProps) {
  const [open, setOpen] = useState(false);
  const { forecast, assumption } = props.comparison.centralForecast;
  const gap = forecast.accessibleCapitalExhaustionDate;
  const end = forecast.points.at(-1)?.date;
  if (!end) return null;
  return (
    <section
      className="min-w-0 space-y-3 rounded-lg border p-4 text-sm"
      aria-label="Lifetime forecast"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">Lifetime balances</h3>
          <p>
            {assumption.name} ·{" "}
            {gap
              ? `First shortfall on the ${format(parseISO(gap), "d MMM yyyy")} statement`
              : `All spending covered through ${format(parseISO(end), "d MMM yyyy")}`}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide monthly balances" : "Explore monthly balances"}
        </Button>
      </div>
      {open && <LifetimeExplorer {...props} />}
    </section>
  );
}
