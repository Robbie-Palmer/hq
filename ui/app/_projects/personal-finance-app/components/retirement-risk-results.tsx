"use client";

import { format, parseISO } from "date-fns";
import { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  fundingStats,
  inspectTrial,
  type PathSummary,
  type RiskStudy,
} from "../domain/retirementRisk";
import { formatCurrency, formatCurrencyAxisTick } from "../lib/presentation";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import { planningSeriesColor } from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";

type PathKey = "fixed" | "alternative";
type ResultProps = Readonly<{ study: RiskStudy }>;
type Pair = ReturnType<typeof inspectTrial>;
const month = (date?: string) =>
  date ? format(parseISO(date), "MMM yyyy") : "";
const money = (n: number) => formatCurrency(n, "GBP");

function gapSummary({
  first,
  months,
  gap,
}: Pick<PathSummary, "first" | "months" | "gap">) {
  return first
    ? `First gap ${month(first)} · ${months} months short · ${money(gap)} unmet`
    : "All spending covered";
}

function PathCard({
  study,
  selection,
  mode,
  title,
}: Readonly<{
  study: RiskStudy;
  selection: Pair;
  mode: PathKey;
  title: string;
}>) {
  const paths = study.pairs.map((pair) => pair[mode]);
  const { funded: count, averageGap, averageCuts } = fundingStats(paths);
  const path = selection[mode];
  return (
    <div className="space-y-1 rounded-md border px-3 py-2 tabular-nums">
      <h4 className="font-medium">{title}</h4>
      <p>
        <strong>{((100 * count) / paths.length).toFixed(1)}%</strong> funded (
        {count}/{paths.length})
      </p>
      {averageGap > 0 && (
        <p>Average gap in underfunded paths · {money(averageGap)}</p>
      )}
      {averageCuts > 0 && (
        <p>Average cuts across all paths · {money(averageCuts)}</p>
      )}
      <p className="border-t pt-1 text-xs text-muted-foreground">
        Selected path
      </p>
      <p>{gapSummary(path)}</p>
      <p>
        {money(path.balances.at(-1) ?? 0)} left{" "}
        {path.cuts > 0 && <>· {money(path.cuts)} spending cuts</>}
      </p>
    </div>
  );
}

function SampleNotes({ study }: Readonly<{ study: RiskStudy }>) {
  const { sample, experiment, horizon, dates, pairs } = study;
  if (experiment.kind === "simulation" && experiment.usePlanReturns)
    return <p>Single forecast with the plan’s account returns.</p>;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        {sample.annual.length} complete UK years ({sample.annual[0]?.year}–
        {sample.annual.at(-1)?.year}). Market paths start in{" "}
        {month(dates[horizon.firstIndex])}. Funding counts every month through{" "}
        {month(dates.at(-1))}, including gaps before retirement.
      </p>
      <p>
        {experiment.kind === "replay"
          ? "Historical windows overlap."
          : "Trials resample the same history."}{" "}
        These frequencies describe this sample and cannot predict your personal
        odds.
      </p>
      {experiment.kind === "replay" && (
        <details>
          <summary className="cursor-pointer">
            {pairs.length} complete windows · {sample.excluded.length} excluded
            starts
          </summary>
          <p>
            Missing returns, missing CPI change or too few years to cover{" "}
            {horizon.months} months. Excluded starts include{" "}
            {sample.excluded.join(", ")}.
          </p>
        </details>
      )}
    </div>
  );
}

type ChartProps = Readonly<{
  study: RiskStudy;
  selection: Pair;
  alternativeTitle: string;
  control: boolean;
}>;
type DataPoint = RiskStudy["distribution"]["fixed"][number];

function chartData(distribution: DataPoint[], selection: Pair) {
  return distribution.map(({ time, low, middle, high }) => ({
    time,
    range: [low, high],
    middle,
    fixed: selection.fixed.balances[time],
    alternative: selection.alternative.balances[time],
  }));
}

function BandChoice({
  control,
  alternativeTitle,
  focus,
  setFocus,
}: Readonly<{
  control: boolean;
  alternativeTitle: string;
  focus: PathKey;
  setFocus: (key: PathKey) => void;
}>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-medium">
        Accessible assets and locked pensions · projected GBP
      </h4>
      {!control && (
        <label>
          Percentile band{" "}
          <select
            value={focus}
            onChange={(e) =>
              setFocus(e.target.value === "fixed" ? "fixed" : "alternative")
            }
            className="rounded-md border bg-background px-2 py-1"
          >
            <option value="fixed">Original paths</option>
            <option value="alternative">{alternativeTitle}</option>
          </select>
        </label>
      )}
    </div>
  );
}

const rangeLabel = (value: string | number) =>
  Array.isArray(value) ? value.map(money).join(" – ") : money(Number(value));

type PlotProps = Readonly<{
  config: Record<string, { label: string; color: string }>;
  data: ReturnType<typeof chartData>;
  label: (index: number) => string;
  time: number;
  setInspect: (index: number) => void;
}>;
function PercentilePlot({ config, data, label, time, setInspect }: PlotProps) {
  const series = Object.entries(config);
  return (
    <ChartContainer
      config={config}
      className="aspect-auto w-full min-w-0"
      role="img"
      aria-label="Selected balances over time with the sample median and 10th to 90th percentiles"
    >
      <ResponsiveContainer width="100%" height={230}>
        <ComposedChart
          data={data}
          onClick={({ activeLabel }) => {
            if (activeLabel != null) setInspect(Number(activeLabel));
          }}
        >
          <CartesianGrid vertical={false} className="stroke-muted" />
          <XAxis dataKey="time" tickFormatter={label} minTickGap={25} />
          <YAxis
            width={65}
            tickFormatter={(n) => formatCurrencyAxisTick(n, "GBP")}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatHeading={(n) => label(Number(n))}
                formatValue={rangeLabel}
              />
            }
          />
          {series.map(([key, item]) =>
            key === "range" ? (
              <Area
                key={key}
                dataKey={key}
                fill={item.color}
                fillOpacity={0.18}
                stroke="none"
                isAnimationActive={false}
              />
            ) : (
              <Line
                key={key}
                dataKey={key}
                stroke={item.color}
                strokeDasharray={key === "middle" ? "4 4" : undefined}
                dot={false}
                strokeWidth={key === "middle" ? 1 : 2}
                isAnimationActive={false}
              />
            ),
          )}
          <ReferenceLine x={time} stroke="currentColor" strokeOpacity={0.5} />
        </ComposedChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function PortfolioPlot({
  control,
  alternativeTitle,
  ...plot
}: Omit<PlotProps, "config"> &
  Pick<ChartProps, "alternativeTitle" | "control">) {
  const config = {
    range: { label: "10th–90th percentile", color: planningSeriesColor(1) },
    middle: { label: "Median", color: planningSeriesColor(1) },
    fixed: { label: "Selected path", color: planningSeriesColor(0) },
    alternative: { label: alternativeTitle, color: planningSeriesColor(2) },
  };

  const visible = control ? { fixed: config.fixed } : config;
  const series = Object.entries(visible);
  return (
    <>
      <PercentilePlot config={visible} {...plot} />
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {series.map(([key, item]) => (
          <span key={key} className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: item.color }}
            />
            {item.label}
          </span>
        ))}
      </div>
    </>
  );
}

function PathChart(props: ChartProps) {
  const { study, selection, control, alternativeTitle } = props;
  const [window, setWindow] = useState<[number, number] | null>(null);
  const [focus, setFocus] = useState<PathKey>("fixed");
  const [inspect, setInspect] = useState(study.horizon.firstIndex);
  const [start, end] = planningDateWindow(study.dates.length, window);
  const time = Math.min(end, Math.max(start, inspect));
  const label = (index: number) => month(study.dates[index]);
  const distribution = study.distribution[focus];

  const point = distribution[time];
  return (
    <div className="min-w-0 space-y-3">
      <BandChoice
        control={control}
        alternativeTitle={alternativeTitle}
        focus={focus}
        setFocus={setFocus}
      />
      <PortfolioPlot
        control={control}
        alternativeTitle={alternativeTitle}
        data={chartData(distribution.slice(start, end + 1), selection)}
        time={time}
        setInspect={setInspect}
        label={label}
      />
      <PlanningDateRange
        dates={study.dates}
        range={[start, end]}
        name="Risk paths"
        onChange={setWindow}
      />
      <PlanningTimeSlider
        label="Inspect month"
        minimum={start}
        maximum={end}
        value={time}
        display={label(time)}
        onChange={setInspect}
      />
      {!control && (
        <p className="text-xs text-muted-foreground">
          Middle 80% at {label(time)} · {money(point?.low ?? 0)} to{" "}
          {money(point?.high ?? 0)} · median {money(point?.middle ?? 0)}
        </p>
      )}
      <MonthlyDetail {...props} time={time} />
    </div>
  );
}
function MonthlyDetail({
  study,
  selection,
  time,
  alternativeTitle,
  control,
}: ChartProps & Readonly<{ time: number }>) {
  const { paths } = selection;
  const row = paths.fixed[time];
  const other = paths.alternative[time];
  if (!row || !other) return null;
  const observation =
    selection.trial.observations[
      Math.floor((time - study.horizon.firstIndex) / 12)
    ];
  return (
    <div className="space-y-2">
      {observation && (
        <p>
          Original path uses {observation.year} ·{" "}
          {(observation.real * 100).toFixed(1)}% real return for the year
        </p>
      )}
      <table className="w-full text-right text-xs tabular-nums">
        <caption className="sr-only">
          Balances and spending for {month(row.date)}
        </caption>
        <thead>
          <tr>
            <th className="text-left">{month(row.date)}</th>
            <th>Selected path</th>
            {!control && <th>{alternativeTitle}</th>}
          </tr>
        </thead>
        <tbody>
          {(
            [
              ["Accessible", "accessible"],
              ["Locked pension", "restrictedPension"],
              ["Recurring spend", "spending"],
              ["Shortfall", "shortfall"],
            ] as const
          ).map(([label, key]) => (
            <tr className="border-t" key={key}>
              <th className="py-1 text-left font-normal">{label}</th>
              <td>{money(row[key])}</td>
              {!control && <td>{money(other[key])}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TrialChoice({
  study,
  selected,
  setId,
}: ResultProps & Readonly<{ selected: Pair; setId: (id: number) => void }>) {
  const replay = study.experiment.kind === "replay";
  return (
    <label className="grid min-w-0 gap-1">
      {replay ? "Historical start year" : "Trial"} · largest gaps first
      <select
        value={selected.trial.id}
        className="h-9 w-full min-w-0 rounded-md border bg-background px-2"
        onChange={(event) => setId(Number(event.target.value))}
      >
        {study.pairs.map(({ trial, fixed }) => (
          <option key={trial.id} value={trial.id}>
            {trial.id} · {gapSummary(fixed)} · {money(fixed.remaining)} left
          </option>
        ))}
      </select>
    </label>
  );
}

export function RetirementRiskResults({ study }: ResultProps) {
  const [id, setId] = useState<number>();
  const trial = (
    study.pairs.find((pair) => pair.trial.id === id) ?? study.pairs[0]
  )?.trial;
  const selected = useMemo(
    () => trial && inspectTrial(study, trial),
    [study, trial],
  );
  const replay = study.experiment.kind === "replay";
  const control =
    study.experiment.kind === "simulation" && study.experiment.usePlanReturns;
  const alternativeTitle = replay ? "Reversed months" : "Cut after losses";
  return (
    <div className="min-w-0 space-y-3">
      <SampleNotes study={study} />
      {selected ? (
        <>
          {!control && (
            <TrialChoice study={study} selected={selected} setId={setId} />
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <PathCard
              study={study}
              selection={selected}
              mode="fixed"
              title={replay ? "Historical order" : "Planned spending"}
            />
            {!control && (
              <PathCard
                study={study}
                selection={selected}
                mode="alternative"
                title={alternativeTitle}
              />
            )}
          </div>
          <PathChart
            study={study}
            selection={selected}
            alternativeTitle={alternativeTitle}
            control={control}
          />
        </>
      ) : (
        <p>
          No complete window covers this retirement. Shorten the horizon or
          simulate returns.
        </p>
      )}
    </div>
  );
}
