"use client";

import { settle, sumAmounts } from "finance-money";
import { useState } from "react";
import type {
  Currency,
  EmergencyFundAnalysis,
  EmergencyFundStressResult,
} from "@/app/_projects/personal-finance-app/domain";
import {
  formatAccountCurrency,
  formatCurrencyAxisTick,
} from "@/app/_projects/personal-finance-app/lib";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";

function reserveLabel(months: number | null) {
  return months == null ? "Current reserve" : `${months}-month target`;
}

function monthLabel(month: number) {
  return month === 0 ? "Start" : `Month ${month}`;
}

function ReserveBalance({
  result,
  month,
  currency,
  color,
}: Readonly<{
  result: EmergencyFundStressResult;
  month: number;
  currency: Currency;
  color: string;
}>) {
  const point = result.path[month - 1];
  const money = (value: number) => formatAccountCurrency(value, currency);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2">
      <dt className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: color }}
        />
        {reserveLabel(result.policyMonths)}
      </dt>
      <dd className="text-right tabular-nums">
        {money(point?.reserveBalance ?? result.startingReserve)}
        {result.firstShortfallMonth != null && (
          <span className="block text-xs text-destructive">
            First shortfall in month {result.firstShortfallMonth} ·{" "}
            {money(result.totalShortfall)} uncovered in total
          </span>
        )}
        {point != null && point.uncoveredShortfall > 0 && (
          <span className="block text-xs text-destructive">
            {money(point.uncoveredShortfall)} uncovered this month
          </span>
        )}
      </dd>
    </div>
  );
}

type ReserveChartProps = Readonly<{
  paths: [EmergencyFundStressResult, ...EmergencyFundStressResult[]];
  currency: Currency;
}>;

function ReserveChart({ paths, currency }: ReserveChartProps) {
  const [month, setMonth] = useState(0);
  const duration = paths[0].path.length;
  const index = Math.min(month, duration);
  const series = reserveSeries(paths);
  return (
    <>
      <ul
        aria-label="Reserve chart legend"
        className="flex flex-wrap gap-x-5 gap-y-2 text-sm"
      >
        {series.map(({ id, label, color }) => (
          <li key={id} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="h-0.5 w-4 rounded-full"
              style={{ backgroundColor: color }}
            />
            {label}
          </li>
        ))}
      </ul>
      <PlanningSeriesChart
        data={reservePoints(paths)}
        series={series}
        label={
          paths.length > 1
            ? "Current and target reserve under stress"
            : "Current reserve under stress"
        }
        timeLabel={monthLabel}
        formatValue={(value) => formatCurrencyAxisTick(value, currency)}
        formatTooltipValue={(value) => formatAccountCurrency(value, currency)}
        selected={index}
      />
      <PlanningTimeSlider
        label="Inspect reserve at"
        display={monthLabel(index)}
        value={index}
        maximum={duration}
        onChange={setMonth}
      />
      <dl className="divide-y border-y text-sm">
        {paths.map((result, i) => (
          <ReserveBalance
            key={reserveLabel(result.policyMonths)}
            result={result}
            color={planningSeriesColor(i)}
            month={index}
            currency={currency}
          />
        ))}
      </dl>
    </>
  );
}

function ReserveStressChart({
  currentResults,
  policyResults,
  currency,
}: Readonly<{
  currentResults: EmergencyFundStressResult[];
  policyResults: EmergencyFundStressResult[];
  currency: Currency;
}>) {
  const [scenarioId, setScenarioId] = useState(currentResults[0]?.scenarioId);
  const current =
    currentResults.find((item) => item.scenarioId === scenarioId) ??
    currentResults[0];
  if (!current) return null;
  const paths: ReserveChartProps["paths"] = [
    current,
    ...policyResults.filter((item) => item.scenarioId === current.scenarioId),
  ];
  return (
    <div className="space-y-3">
      <label className="grid max-w-sm gap-1 text-sm">
        <span>Stress scenario</span>
        <select
          className="h-9 w-full rounded-md border border-input bg-background px-2"
          value={current.scenarioId}
          onChange={(event) => setScenarioId(event.currentTarget.value)}
        >
          {currentResults.map(({ scenarioId: id, scenarioName }) => (
            <option key={id} value={id}>
              {scenarioName}
            </option>
          ))}
        </select>
      </label>
      <DecisionCosts current={current} currency={currency} />
      <ReserveChart
        key={current.scenarioId}
        paths={paths}
        currency={currency}
      />
    </div>
  );
}

function targetPosition(
  policy: EmergencyFundAnalysis["policyTargets"][number],
  currency: Currency,
) {
  const gap = settle(policy.fundingGap);
  const surplus = settle(policy.availableAboveTarget);
  if (gap > 0) return `${formatAccountCurrency(gap, currency)} short`;
  if (surplus > 0)
    return `${formatAccountCurrency(surplus, currency)} above target`;
  return "On target";
}

export function EmergencyFundResults({
  analysis,
  baseCurrency,
  hasSpendingEstimate,
}: Readonly<{
  analysis: EmergencyFundAnalysis;
  baseCurrency: Currency;
  hasSpendingEstimate: boolean;
}>) {
  const money = (value: number) => formatAccountCurrency(value, baseCurrency);
  const coverageMonths = hasSpendingEstimate
    ? analysis.accessibleCoverageMonths
    : null;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <strong>{money(analysis.accessibleFunds)}</strong> accessible today.
        {coverageMonths == null
          ? " Coverage needs a spending estimate. The chart includes only known costs."
          : ` Covers ${coverageMonths.toFixed(1)} months at ${money(analysis.monthlyEssentialNeed)}/month of essentials.`}
      </p>
      {coverageMonths != null && (
        <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {analysis.policyTargets.map((policy) => (
            <li key={policy.months}>
              {reserveLabel(policy.months)} {money(policy.target)}
              <span className="block text-muted-foreground">
                {targetPosition(policy, baseCurrency)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ReserveStressChart
        currentResults={analysis.currentResults}
        policyResults={coverageMonths == null ? [] : analysis.policyResults}
        currency={baseCurrency}
      />
    </div>
  );
}

function reserveSeries(paths: ReserveChartProps["paths"]) {
  return paths.map(({ policyMonths }, i) => ({
    id: String(i),
    label: reserveLabel(policyMonths),
    color: planningSeriesColor(i),
  }));
}

function reservePoints(paths: ReserveChartProps["paths"]) {
  return Array.from({ length: paths[0].path.length + 1 }, (_, time) => ({
    time,
    ...Object.fromEntries(
      paths.map((result, i) => [
        String(i),
        time === 0
          ? result.startingReserve
          : result.path[time - 1]?.reserveBalance,
      ]),
    ),
  }));
}

function DecisionCosts({
  current,
  currency,
}: Readonly<{ current: EmergencyFundStressResult; currency: Currency }>) {
  const missing = current.unconvertedDecisionCostIds.length;
  const costs = settle(
    sumAmounts(...current.path.map((point) => point.decisionCosts)),
  );
  return (
    <>
      {missing > 0 && (
        <p className="text-sm text-destructive">
          Stress results omit {missing}{" "}
          {missing === 1 ? "decision cost" : "decision costs"} with missing
          exchange rates.
        </p>
      )}
      {costs !== 0 && (
        <p className="text-sm text-muted-foreground">
          Includes {formatAccountCurrency(Math.abs(costs), currency)} in net{" "}
          {costs > 0 ? "costs" : "receipts"} from selected decisions.
        </p>
      )}
    </>
  );
}
