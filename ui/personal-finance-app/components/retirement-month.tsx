"use client";

import { Button } from "@hq/ui/button";
import { Input as MonthInput } from "@hq/ui/input";
import { retirementMonths } from "finance-portfolio";
import { useId, useMemo, useState } from "react";
import type { Input, Output } from "../domain/comparisonTasks";
import { monthLabel } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Request = Input<"month">;
type Result = Output<"month">;
type Row = Result["rows"][number];
type Study = Request["study"];

function PathDetail({
  row,
  reference,
}: Readonly<{
  row: Row;
  reference: string | undefined;
}>) {
  const { trials, beforeRetirement, beforeAccess, bridgeEnd, belowReserve } =
    row;
  const { funded, later } = row;
  const failures = trials - funded;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer py-1">
        {funded} funded · {failures} with a shortfall
      </summary>
      {reference && (
        <p>
          Compared with {reference}, this option avoided a shortfall in{" "}
          {row.gained} paths and introduced one in {row.lost}.
        </p>
      )}
      {failures > 0 && (
        <p>
          First shortfall · {beforeRetirement} before retirement
          {bridgeEnd &&
            `, ${beforeAccess} during retirement before pension access in ${monthLabel(bridgeEnd)}`}
          , {later} {bridgeEnd ? "after access" : "in retirement"}.
        </p>
      )}
      {belowReserve != null && (
        <p>
          Below the cash reserve at retirement in {belowReserve} paths. This is
          separate from covering spending.
        </p>
      )}
    </details>
  );
}

function PathBar({ row, target }: Readonly<{ row: Row; target?: number }>) {
  return (
    <div aria-hidden className="relative h-2 bg-muted rounded">
      <div
        className="h-full bg-primary/60 rounded"
        style={{ width: `${row.rate}%` }}
      />
      {target != null && (
        <div
          className="absolute top-1/2 h-3 w-px -translate-y-1/2 bg-primary"
          style={{ left: `${target}%` }}
        />
      )}
    </div>
  );
}
function MonthOutcomes({
  result,
  names,
  reference,
  target,
}: Readonly<{
  result: Result;
  names: Map<string, string>;
  reference: string;
  target?: number;
}>) {
  const rows = result.rows.toSorted((a, b) => b.rate - a.rate);
  const first = rows[0];
  if (!first) return null;
  const leaders = rows.filter((row) => row.rate === first.rate);
  const summary =
    leaders.length === 1
      ? `${names.get(first.key)} covered the most paths`
      : `${leaders.length} options tied for the most funded paths`;
  const heading =
    first.funded === 0
      ? "All options fell short on every path for retirement"
      : summary;
  return (
    <div className="space-y-2">
      <p aria-live="polite" className="font-semibold">
        {target != null && first.rate < target
          ? `No option reached ${target}%`
          : heading}{" "}
        in {monthLabel(result.retirementDate)}
      </p>
      <ul className="divide-y">
        {rows.map((row) => (
          <li key={row.key} className="py-2 space-y-1">
            <div className="flex justify-between gap-2">
              <strong className="break-words min-w-0">
                {names.get(row.key)}
              </strong>
              <span className="tabular-nums shrink-0">
                {Number(row.rate.toFixed(2))}%
              </span>
            </div>
            <PathBar row={row} target={target} />
            <PathDetail
              row={row}
              reference={
                row.key === reference ? undefined : names.get(reference)
              }
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function useMonthCheck({
  study,
  stress,
  first,
}: Pick<MonthProps, "study" | "stress" | "first">) {
  const field = useId();
  const plan = "plan" in study ? study.plan : study.candidates[0]?.plan;
  const dates = useMemo(
    () => (plan ? retirementMonths(plan).filter((d) => d >= study.today) : []),
    [plan, study.today],
  );
  const [month, setMonth] = useState(
    (first ?? plan?.retirementDate ?? "").slice(0, 7),
  );
  const date = `${month}-01`;
  const request = useMemo(
    () => ({ study, stress, date }),
    [study, stress, date],
  );
  const { pending, status, result, reset, run } = useComparison(
    request,
    "month",
  );
  const { validationTrials = 1000, minimumSuccess } =
    "settings" in study
      ? study.settings
      : { validationTrials: study.trials, minimumSuccess: undefined };
  return {
    field,
    plan,
    dates,
    month,
    setMonth,
    date,
    request,
    pending,
    status,
    result,
    reset,
    run,
    validationTrials,
    minimumSuccess,
  };
}
type MonthProps = {
  study: Study;
  stress: Request["stress"];
  first?: string | null;
  names: Map<string, string>;
  reference: string;
};

function MonthControls({
  check,
}: Readonly<{ check: ReturnType<typeof useMonthCheck> }>) {
  const {
    field,
    month,
    dates,
    setMonth,
    date,
    pending,
    result,
    reset,
    run,
    request,
    validationTrials,
  } = check;
  const action = result
    ? "Hide path comparison"
    : `Check ${validationTrials.toLocaleString("en-GB")} paths`;
  return (
    <div className="flex flex-wrap gap-2 items-end">
      <label htmlFor={field} className="grid gap-1 text-xs">
        Retirement month
        <MonthInput
          placeholder="YYYY-MM"
          id={field}
          type="month"
          required
          value={month}
          min={dates[0]?.slice(0, 7)}
          max={dates.at(-1)?.slice(0, 7)}
          onChange={(e) => setMonth(e.target.value)}
        />
      </label>
      <Button
        size="sm"
        type="button"
        disabled={!dates.includes(date)}
        onClick={() => (pending || result ? reset() : void run(request))}
      >
        {pending ? "Cancel check" : action}
      </Button>
    </div>
  );
}
const stressDescription = {
  shock: "Investments fall 25% at retirement.",
  higherSpending: "Ongoing spending rises by 10%.",
  now: "Using planned spending.",
};

export function RetirementMonth(props: Readonly<MonthProps>) {
  const { study, stress, names, reference } = props;
  const check = useMonthCheck(props);
  const { dates, minimumSuccess, plan, status, result } = check;
  if (!dates.length || !names.has(reference)) return null;
  const { stocks, cash } = study.mix;
  return (
    <section
      aria-label="Compare at one retirement date"
      className="border-t pt-3 space-y-2"
    >
      <h5 className="font-medium">
        Compare all options at one retirement date
      </h5>
      <MonthControls check={check} /> {status && <output>{status}</output>}
      <p className="text-xs text-muted-foreground">
        {stressDescription[stress]} Share of paths covering every payment
        through {monthLabel(plan?.endDate ?? null)}. Same five-year blocks of UK
        market history for every option, separate from the initial ranking.
        Investment mix {stocks}% stocks, {100 - stocks - cash}% gilts, {cash}%
        cash.
        {minimumSuccess != null &&
          ` Marker shows your ${minimumSuccess}% target.`}
      </p>
      {result && (
        <MonthOutcomes
          result={result}
          reference={reference}
          names={names}
          target={minimumSuccess}
        />
      )}
    </section>
  );
}
