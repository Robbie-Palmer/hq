"use client";
import { Button } from "@hq/ui/button";
import type { HouseholdPlan } from "finance-portfolio";
import { useMemo } from "react";
import type { Output } from "../domain/comparisonTasks";
import type { Household } from "../domain/household";
import { agesAtFi } from "../domain/profileAge";
import { todayIsoDate } from "../lib";
import { monthLabel } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

export function TimelineMilestones({
  baseline,
  scenario,
  household,
}: Readonly<{
  baseline: HouseholdPlan;
  scenario: HouseholdPlan;
  household: Household;
}>) {
  const earliest = todayIsoDate();
  const input = useMemo(
    () => ({ baseline, scenario, earliest }),
    [baseline, scenario, earliest],
  );
  const { run, result, pending, status, reset } = useComparison(
    input,
    "timelines",
  );
  if (!result)
    return (
      <tr>
        <td colSpan={3} className="text-left py-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => (pending ? reset() : void run(input))}
          >
            {pending ? "Cancel search" : "Compare FI dates and market stress"}
          </Button>
          <output className="ml-2">{status}</output>
        </td>
      </tr>
    );
  return <MilestoneRows result={result} household={household} />;
}

function MilestoneRows({
  result,
  household,
}: Readonly<{ result: Output<"timelines">; household: Household }>) {
  const date = (d: string | null) =>
    d
      ? [monthLabel(d), agesAtFi(household, d)].filter(Boolean).join(" · ")
      : "Not reached";
  const gap = (d?: string | null) => {
    if (d === null) return "Outside forecast";
    return d ? `Gap in ${monthLabel(d)}` : "Covered";
  };
  const { before, after } = result;
  return (
    <>
      {[
        ["Full FI", date(before.full), date(after.full)],
        ["Coast FI", date(before.coast), date(after.coast)],
        [
          "25% investment fall at retirement",
          gap(before.shockGap),
          gap(after.shockGap),
        ],
      ].map(([label, left, right]) => (
        <tr key={label} className="border-t">
          <th className="py-2 text-left font-normal" scope="row">
            {label}
          </th>
          <td>{left}</td>
          <td>{right}</td>
        </tr>
      ))}
      <tr>
        <td
          colSpan={3}
          className="text-xs text-left text-muted-foreground py-2"
        >
          Full FI shows the first statement without pay that leaves every bill
          funded through the forecast end. The last workers can extend their
          final roles. Coast FI assumes work covers regular spending and
          mortgage instalments until the planned stop, without new pension
          contributions or savings.
        </td>
      </tr>
    </>
  );
}
