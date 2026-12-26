"use client";

import { Button } from "@hq/ui/button";
import {
  type HouseholdPlan,
  type RentalMonth,
  rentalEntry,
} from "finance-portfolio";
import type { RentalProperty } from "personal-finance-contracts/planner-drafts";
import { useState } from "react";
import { rentalAlternatives } from "../domain/rentalAlternatives";
import { todayIsoDate } from "../lib";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { RentalBreakdown } from "./rental-breakdown";
import { RetirementRanking } from "./retirement-ranking";
import { SaleFunding } from "./sale-funding";
import { compact, gbp, monthLabel } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

const small = "text-xs text-muted-foreground";
const panel = "rounded-lg border p-3 space-y-3";

function Figures({ items }: Readonly<{ items: [string, string][] }>) {
  return (
    <dl className="grid grid-cols-2 gap-3 tabular-nums md:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className={small}>{label}</dt>
          <dd className="font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type Alternatives = ReturnType<typeof rentalAlternatives>;
function Paths({ paths }: Readonly<{ paths: Alternatives }>) {
  const [metric, choose] = useState<"accessible" | "netWorth">("netWorth");
  const [range, setRange] = useState<[number, number] | null>(null);
  const dates = paths[0]?.rows.map((row) => row.date) ?? [];
  const [start, end] = planningDateWindow(dates.length, range);
  const series = paths.map(({ key, label }, index) => ({
    id: key,
    label,
    color: planningSeriesColor(index),
  }));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {(["netWorth", "accessible"] as const).map((key) => (
          <Button
            type="button"
            key={key}
            size="sm"
            variant={metric === key ? "secondary" : "ghost"}
            aria-pressed={metric === key}
            onClick={() => choose(key)}
          >
            {key === "netWorth" ? "Net worth" : "Accessible assets"}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-3 text-xs">
        {series.map((item) => (
          <span key={item.id}>
            <span style={{ color: item.color }}>●</span> {item.label}
          </span>
        ))}
      </div>
      <PlanningSeriesChart
        label="Rental alternatives"
        series={series}
        data={dates.slice(start, end + 1).map((_, offset) => ({
          time: offset + start,
          ...Object.fromEntries(
            paths.map((path) => [
              path.key,
              path.rows[offset + start]?.[metric],
            ]),
          ),
        }))}
        timeLabel={(index) => monthLabel(dates[Math.round(index)] ?? null)}
        formatValue={compact}
        formatTooltipValue={gbp}
      />
      <PlanningDateRange
        dates={dates}
        range={[start, end]}
        onChange={setRange}
        name="Rental comparison"
      />
      {paths.map(({ key, label, summary, rows, plan }) => (
        <section className="space-y-1 border-t pt-2" key={key}>
          <h5 className="font-medium">{label}</h5>
          <SaleFunding plan={plan} rows={rows} currency="GBP" />
          <Figures
            items={[
              ["End net worth", compact(summary.netWorth)],
              ["End accessible", compact(rows.at(-1)?.accessible ?? 0)],
              ["Bridge gap", gbp(summary.bridgeGap)],
              [
                "First shortfall",
                summary.shortfall ? monthLabel(summary.shortfall) : "None",
              ],
            ]}
          />
        </section>
      ))}
    </div>
  );
}

function Compare({
  plan,
  rental,
}: Readonly<{ plan: HouseholdPlan; rental: RentalProperty }>) {
  const { run, result, status, pending, reset } = useComparison(plan, "rank");
  const [trial, setTrial] = useState<{
    source: HouseholdPlan;
    paths: Alternatives;
  }>();
  function compare() {
    const paths = rentalAlternatives(plan, rental);
    setTrial({ source: plan, paths });
    void run({
      today: todayIsoDate(),
      candidates: paths.map(({ key, label, plan: candidate }) => ({
        key,
        label,
        plan: candidate,
      })),
    });
  }
  return (
    <section className={panel}>
      <h5 className="font-semibold">Let or invest?</h5>
      <p className={small}>
        {rental.existing
          ? "Sell in the first forecast month and invest the proceeds after costs and tax."
          : "Invest the same deposit, fees and purchase tax on the purchase date."}{" "}
        The alternative earns {rental.benchmarkRate}% a year after tax and
        inflation. A later sale leaves the proceeds in the plan&apos;s cash
        account.
      </p>
      {!rental.saleDate && (
        <p className={small}>
          The sale comparison uses ten years or the end of the plan if sooner.
          Enter a sale month to change it.
        </p>
      )}
      <p className={small}>
        The stress case adds three initial empty months, a £5,000 repair and two
        percentage points to the rate{" "}
        {rental.resetDate ? "at refinancing" : "from the start"}. It follows
        your sale choice.
      </p>
      <Button
        size="sm"
        type="button"
        variant="outline"
        onClick={pending ? reset : compare}
      >
        {pending ? "Cancel search" : "Compare paths and retirement dates"}
      </Button>
      {trial?.source === plan && <Paths paths={trial.paths} />}
      {status && <p role="status">{status}</p>}
      {result && (
        <>
          <h5 className="font-semibold">Earliest funded retirement</h5>
          <p className={small}>
            The chart above keeps your work dates. This search moves the final
            stop date until spending is covered through{" "}
            {monthLabel(plan.endDate)}.
          </p>
          <RetirementRanking
            options={result.rows}
            reference="invest"
            referenceLabel="investing"
            start={plan.startDate}
            through={plan.endDate}
          />
          {result.excluded.length > 0 && (
            <p role="alert">{result.excluded.join(" ")}</p>
          )}
        </>
      )}
    </section>
  );
}

export function RentalResults({
  rental,
  plan,
  months,
}: Readonly<{
  rental: RentalProperty;
  plan: HouseholdPlan;
  months: RentalMonth[];
}>) {
  const first = months.find((month) => !month.purchase);
  const sale = months.find((month) => month.sale);
  const entry = rentalEntry(rental);
  const opening = months[0];
  const year = months.filter((month) => !month.purchase).slice(0, 12);
  const total = (key: "rent" | "incomeTax" | "netRent") =>
    gbp(year.reduce((sum, month) => sum + month[key], 0));
  const service = year.reduce(
    (sum, month) => sum + month.principal + month.interest + month.resetFee,
    0,
  );
  return (
    <>
      <section className="rounded-lg bg-muted/40 border space-y-2 p-3">
        <Figures
          items={[
            [
              rental.existing ? "Opening equity" : "Upfront cash",
              gbp(
                rental.existing ? entry.deposit : (opening?.openingCost ?? 0),
              ),
            ],
            ["Gross yield", `${entry.grossYield.toFixed(2)}%`],
            ["Net operating yield", `${entry.netYield.toFixed(2)}%`],
            [
              "First let month · net",
              first ? gbp(first.netRent) : "Outside plan",
            ],
          ]}
        />
        <p className={small}>
          Yields use the opening value. Net yield allows for voids and running
          costs before mortgage and tax.
        </p>
        {year.length > 0 && (
          <>
            <h5 className="font-medium">
              First {year.length} {year.length === 1 ? "month" : "months"} of
              letting
            </h5>
            <Figures
              items={[
                ["Rent collected", total("rent")],
                ["Loan payments and fees", gbp(service)],
                ["Income tax", total("incomeTax")],
                ["Cash after costs and tax", total("netRent")],
              ]}
            />
          </>
        )}
        {sale && (
          <p>
            {sale.proceeds < 0 ? "Cash needed for sale" : "Net sale proceeds"}{" "}
            in {monthLabel(sale.date)} ·{" "}
            <strong>{gbp(Math.abs(sale.proceeds))}</strong>
          </p>
        )}
      </section>
      <RentalBreakdown months={months} />
      <Compare rental={rental} plan={plan} />
    </>
  );
}
