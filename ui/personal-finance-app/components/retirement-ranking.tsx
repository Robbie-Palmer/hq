"use client";
import { Button } from "@hq/ui/button";
import { differenceInCalendarMonths, parseISO } from "date-fns";
import { type ReactNode, useState } from "react";
import type { Input } from "../domain/comparisonTasks";
import { RetirementMonth } from "./retirement-month";
import { monthLabel } from "./tradeoff-fields";

type Row = {
  key: string;
  label: string;
  now: string | null;
  higherSpending: string | null;
  shock: string | null;
  detail?: ReactNode;
};
const tests = {
  now: "Planned spending",
  higherSpending: "Spend 10% more",
  shock: "25% market fall",
};
type Test = keyof typeof tests;
function months(value: string, reference: string) {
  return differenceInCalendarMonths(parseISO(value), parseISO(reference));
}
export function difference(value: string | null, reference: string | null) {
  if (!value || !reference) return null;
  const delta = months(value, reference);
  if (!delta) return "same month";
  return `${Math.abs(delta)} month${Math.abs(delta) === 1 ? "" : "s"} ${delta < 0 ? "earlier" : "later"}`;
}
function leaders(rows: Row[], key: Test) {
  const first = rows
    .map((r) => r[key])
    .filter((d) => d != null)
    .sort((a, b) => a.localeCompare(b))[0];
  return first ? rows.filter((r) => r[key] === first) : [];
}
function rankingChange(rows: Row[], key: Test) {
  const base = leaders(rows, "now");
  const next = leaders(rows, key);
  if (base.length === next.length && next.every((r) => base.includes(r)))
    return null;
  const names = next.map((r) => r.label).join(", ");
  if (!next.length) return "No option clears the target.";
  return next.length > 1
    ? `Earliest tie between ${names}.`
    : `${names} comes first.`;
}

type RankingProps = {
  study?: Input<"month">["study"];
  options: Row[];
  reference: string;
  referenceLabel: string;
  start: string;
  through: string;
};

function StressSummary({
  options,
  through,
  first,
}: Pick<RankingProps, "options" | "through"> & { first?: string | null }) {
  const spending = rankingChange(options, "higherSpending");
  const fall = rankingChange(options, "shock");

  return (
    <div aria-live="polite" className="space-y-1">
      {spending && <p>10% more ongoing spending · {spending}</p>}
      {fall && <p>25% investment fall at retirement · {fall}</p>}
      {!fall && !spending && first && (
        <p>Neither stress test changes which plans qualify earliest.</p>
      )}
      {!first && <p>No option met your target by {monthLabel(through)}.</p>}
    </div>
  );
}

function RankedChoices({
  rows,
  reference,
  referenceLabel,
  test,
  start,
}: Pick<RankingProps, "reference" | "referenceLabel" | "start"> & {
  rows: Row[];
  test: Test;
}) {
  const baseline = rows.find((row) => row.key === reference)?.[test] ?? null;
  const first = rows[0]?.[test];
  const range = Math.max(
    1,
    ...rows.flatMap((row) =>
      [row.now, row.higherSpending, row.shock].map((date) =>
        date ? months(date, start) : 0,
      ),
    ),
  );

  return (
    <ul className="divide-y">
      {rows.map((row) => {
        const date = row[test];
        return (
          <li key={row.key} className="space-y-1.5 py-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <strong>{row.label}</strong>
              <span className="tabular-nums">
                {date ? monthLabel(date) : "No qualifying date"}
              </span>
            </div>
            {date && (
              <div className="relative h-1 rounded bg-muted" aria-hidden>
                <div
                  className="h-full rounded bg-primary/50"
                  style={{ width: `${(100 * months(date, start)) / range}%` }}
                />
                <div
                  className={`absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ${date === first ? "bg-primary" : "bg-muted-foreground"}`}
                  style={{ left: `${(100 * months(date, start)) / range}%` }}
                />
              </div>
            )}
            {row.key !== reference && date && baseline && (
              <p>
                {difference(date, baseline)} vs {referenceLabel}
              </p>
            )}
            {test === "now" && row.detail}
          </li>
        );
      })}
    </ul>
  );
}
export function RetirementRanking({
  options,
  reference,
  referenceLabel,
  start,
  through,
  study,
}: Readonly<RankingProps>) {
  const [test, setTest] = useState<Test>("now");
  const rows = options.toSorted((a, b) =>
    (a[test] ?? "z").localeCompare(b[test] ?? "z"),
  );
  const first = rows[0]?.[test];
  return (
    <>
      <fieldset
        className="flex flex-wrap gap-1"
        aria-label="Retirement timing assumptions"
      >
        {(Object.keys(tests) as Test[]).map((key) => (
          <Button
            type="button"
            key={key}
            size="sm"
            variant={key === test ? "secondary" : "outline"}
            aria-pressed={key === test}
            onClick={() => setTest(key)}
          >
            {tests[key]}
          </Button>
        ))}
      </fieldset>
      <StressSummary options={options} through={through} first={first} />
      {first && (
        <p className="text-xs text-muted-foreground">
          Months from {monthLabel(start)} · shorter bars mean earlier retirement
        </p>
      )}
      <RankedChoices
        rows={rows}
        test={test}
        reference={reference}
        referenceLabel={referenceLabel}
        start={start}
      />
      {study && (
        <RetirementMonth
          stress={test}
          first={first}
          study={study}
          reference={reference}
          names={new Map(rows.map((r) => [r.key, r.label]))}
        />
      )}
    </>
  );
}
