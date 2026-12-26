"use client";
import { Button } from "@hq/ui/button";
import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { useMemo, useState } from "react";
import type { Output } from "../domain/comparisonTasks";
import type { scenarioProjection } from "../domain/scenarioComparison";
import { formatCurrency, formatCurrencyAxisTick } from "../lib";
import { InvestmentMix, useMarketMix } from "./investment-mix";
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
import { monthLabel } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Projection = ReturnType<typeof scenarioProjection>;
type ComparisonProps = Readonly<{
  scenario: Projection;
  baseline: Projection;
  reference: string;
  title: string;
}>;
const metrics = {
  netWorth: "Net worth",
  cash: "Cash",
  accessible: "Accessible assets",
  restrictedPension: "Locked pension",
  shortfallDebt: "Borrowing",
};
function TimelinePaths({
  scenario,
  baseline,
  reference,
  title,
}: ComparisonProps) {
  const [metric, setMetric] = useState<keyof typeof metrics>("netWorth");
  const [range, setRange] = useState<CalendarRange>(null);
  const dates = scenario.rows.map((r) => r.date);
  const [start, end] = visibleWindow(dates, range);
  const series = [
    { id: "baseline", label: reference, color: planningSeriesColor(1) },
    { id: "scenario", label: title, color: planningSeriesColor(0) },
  ];
  return (
    <div className="min-w-0 space-y-3">
      <MetricPicker metric={metric} setMetric={setMetric} />
      <div className="flex flex-wrap gap-3 text-xs">
        {series.map((s) => (
          <span key={s.id}>
            <span style={{ color: s.color }}>●</span> {s.label}
          </span>
        ))}
      </div>
      <PlanningSeriesChart
        label={`Timeline comparison · ${metrics[metric]}`}
        series={series}
        data={scenario.rows.slice(start, end + 1).map((row, i) => ({
          time: start + i,
          scenario:
            metric === "cash"
              ? (scenario.cashBalances[start + i] ?? 0)
              : (row[metric] ?? 0),
          baseline:
            metric === "cash"
              ? (baseline.cashBalances[start + i] ?? 0)
              : (baseline.rows[start + i]?.[metric] ?? 0),
        }))}
        timeLabel={(i) =>
          monthLabel(dates[Math.round(i)] ?? scenario.plan.startDate)
        }
        formatValue={(v) => formatCurrencyAxisTick(v, "GBP")}
        formatTooltipValue={(v) => formatCurrency(Math.round(v), "GBP")}
      />
      <PlanningDateRange
        dates={dates}
        range={[start, end]}
        onChange={(indices) => setRange(selectedDates(dates, indices))}
        name="Scenario comparison"
      />
    </div>
  );
}

type Props = ComparisonProps &
  Readonly<{ mix?: RiskMix; changeMix: (value?: RiskMix) => void }>;

export function TimelineComparison(props: Props) {
  const [showRisk, setShowRisk] = useState(false);
  const [showPaths, setShowPaths] = useState(false);
  return (
    <>
      <details onToggle={(event) => setShowPaths(event.currentTarget.open)}>
        <summary className="cursor-pointer">Compare balances over time</summary>
        {showPaths && <TimelinePaths {...props} />}
      </details>
      <details
        onToggle={(event) => setShowRisk(event.currentTarget.open)}
        className="space-y-3 border-t mt-3 pt-3"
      >
        <summary className="font-semibold cursor-pointer">
          How often does each plan cover spending?
        </summary>
        {showRisk && <RiskComparison {...props} />}
      </details>
    </>
  );
}

function RiskComparison({
  baseline,
  scenario,
  reference,
  title,
  mix,
  changeMix,
}: Props) {
  const { mix: weights, ready } = useMarketMix(baseline.plan, mix);
  const input = useMemo(
    () => ({
      baseline: baseline.plan,
      scenario: scenario.plan,
      mix: weights,
      trials: 2000,
    }),
    [baseline, scenario, weights],
  );
  const { pending, status, run, result, reset } = useComparison(
    input,
    "pairedRisk",
  );
  return (
    <>
      <InvestmentMix plan={baseline.plan} value={mix} onChange={changeMix} />
      <p className="text-xs text-muted-foreground">
        Both plans face the same 2,000 sequences of randomly sampled UK market
        years. Cash accounts, property and debts keep their forecast rates. A
        plan counts as funded only if it covers every payment on time.
      </p>
      <Button
        size="sm"
        disabled={pending || !ready}
        onClick={() => void run(input)}
      >
        Run 2,000 paired simulations
      </Button>
      {pending && (
        <Button variant="outline" onClick={reset}>
          Cancel simulation
        </Button>
      )}
      <output aria-label="Simulation status">{status}</output>
      {result && (
        <Outcomes result={result} reference={reference} title={title} />
      )}
    </>
  );
}

function MetricPicker({
  metric,
  setMetric,
}: Readonly<{
  metric: keyof typeof metrics;
  setMetric: (key: keyof typeof metrics) => void;
}>) {
  return (
    <div className="flex flex-wrap gap-1">
      {(Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => (
        <Button
          key={key}
          size="sm"
          variant={metric === key ? "secondary" : "ghost"}
          aria-pressed={metric === key}
          onClick={() => setMetric(key)}
        >
          {metrics[key]}
        </Button>
      ))}
    </div>
  );
}

function Outcomes({
  result,
  reference,
  title,
}: Readonly<{
  result: Output<"pairedRisk">;
  reference: string;
  title: string;
}>) {
  const bar = (label: string, n: number, total: number) => (
    <div>
      <div className="flex justify-between gap-2">
        <span>{label}</span>
        <strong>{((100 * n) / total).toFixed(1)}%</strong>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded bg-muted">
        <div
          className="h-full bg-primary"
          style={{ width: `${(100 * n) / total}%` }}
        />
      </div>
    </div>
  );
  return (
    <>
      {bar(reference, result.both + result.onlyBase, result.trials)}
      {bar(title, result.both + result.onlyScenario, result.trials)}
      <p>
        Both funded in {result.both.toLocaleString("en-GB")} paths · only this
        plan in {result.onlyScenario.toLocaleString("en-GB")} · only the
        comparison in {result.onlyBase.toLocaleString("en-GB")} · neither in{" "}
        {result.neither.toLocaleString("en-GB")}.
      </p>
    </>
  );
}
