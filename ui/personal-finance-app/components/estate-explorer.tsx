"use client";

import { format, parseISO } from "date-fns";
import {
  type InheritanceScenario,
  inheritanceSources,
} from "finance-tax-rules/inheritance-tax";
import { useState } from "react";
import { estateOutcomes } from "../domain/estate";
import type { RetirementStopSearchInput } from "../domain/retirementProjectionRange";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";
import { compact, gbp, monthLabel, selection } from "./tradeoff-fields";
import { useProjection } from "./use-comparison";

type Props = Readonly<{ input: RetirementStopSearchInput }>;

const series = [
  {
    id: "inherited",
    label: "Left to beneficiaries",
    color: planningSeriesColor(0),
  },
  { id: "tax", label: "Inheritance Tax", color: planningSeriesColor(2) },
] as const;

type Point = ReturnType<typeof estateOutcomes>[number];

export function EstateExplorer(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="min-w-0 rounded-md border p-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        Retirement date and inheritance after IHT
      </summary>
      {open && <EstateChart {...props} />}
    </details>
  );
}

function useEstateChart({ input }: Props) {
  const [choice, setChoice] = useState<InheritanceScenario>("standard");
  const oneHome =
    input.facts.accounts.filter((account) => account.assetType === "property")
      .length === 1;
  const scenario = !oneHome && choice === "descendants" ? "standard" : choice;
  const { result: projections, status } = useProjection("estates", input);
  const points = estateOutcomes(projections ?? [], scenario);
  const dates = points.map((point) => point.retirementDate);
  const [window, setWindow] = useState<[number, number] | null>(null);
  const [date, setDate] = useState<string>();
  const initial = dates.indexOf(input.facts.plannedRetirementDate);
  const range = planningDateWindow(
    dates.length,
    window,
    Math.max(initial + 5, 20),
  );
  const [start, end] = range;
  const index = Math.min(
    end,
    Math.max(start, date ? dates.indexOf(date) : initial),
  );
  const point = points[index];
  const data = points.slice(start, end + 1).map(({ time, estimate }) => ({
    time,
    inherited: estimate?.inherited,
    tax: estimate?.tax,
  }));
  return {
    point,
    data,
    status,
    range,
    dates,
    index,
    setDate,
    setWindow,
    scenario,
    setChoice,
    oneHome,
  };
}

function EstateChart({ input }: Props) {
  const view = useEstateChart({ input });
  const { point, data, range, dates, index, setDate, setWindow, scenario } =
    view;
  const [start, end] = range;
  if (!point) return <output>{view.status || "Projecting estates…"}</output>;
  const label = (position: number) => {
    const date = dates[position];
    return date ? format(parseISO(date), "d MMM yyyy") : "";
  };
  return (
    <div className="mt-3 space-y-3">
      <EstateHeading input={input} view={view} />
      <PlanningSeriesChart
        stacked
        data={data}
        series={series}
        label="Inheritance after tax by retirement date"
        timeLabel={label}
        formatValue={compact}
        formatTooltipValue={gbp}
        selected={index}
      />
      <Bequest point={point} />
      <PlanningTimeSlider
        label="Inspect retirement"
        value={index}
        minimum={start}
        maximum={end}
        display={label(index)}
        onChange={(position) => setDate(dates[position])}
      />
      <PlanningDateRange
        name="Estate comparison"
        dates={dates}
        range={range}
        precision="day"
        onChange={setWindow}
      />
      <EstateRules
        scenario={scenario}
        deathDate={input.endDate}
        estimate={point.estimate}
      />
    </div>
  );
}

function EstateHeading({
  input,
  view,
}: Props & { view: ReturnType<typeof useEstateChart> }) {
  const { scenario, setChoice, oneHome } = view;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p>
        Estate in {monthLabel(input.endDate)} by retirement date · today’s
        pounds
      </p>
      <select
        aria-label="Estate beneficiary"
        value={scenario}
        className={`${selection} max-w-full`}
        onChange={(event) =>
          setChoice(event.target.value as InheritanceScenario)
        }
      >
        <option value="standard">Standard allowance</option>
        {oneHome && (
          <option value="descendants">Home to direct descendants</option>
        )}
        <option value="exempt">All to exempt spouse or civil partner</option>
      </select>
    </div>
  );
}

function Bequest({ point }: Readonly<{ point: Point }>) {
  const { estimate } = point;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1" aria-live="polite">
      {estimate ? (
        series.map(({ id, label, color }) => (
          <span key={id} className="flex items-center gap-1.5">
            <span
              className="size-2.5 rounded-full"
              style={{ backgroundColor: color }}
            />
            {label} <strong>{gbp(estimate[id])}</strong>
          </span>
        ))
      ) : (
        <span>
          Spending falls short in {monthLabel(point.gap ?? null)}. No
          inheritance shown.
        </span>
      )}
    </div>
  );
}

function EstateRules({
  scenario,
  deathDate,
  estimate,
}: Readonly<{
  scenario: InheritanceScenario;
  deathDate: string;
  estimate?: NonNullable<Point["estimate"]>;
}>) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {estimate && scenario !== "exempt" && (
        <p>
          Estate in scope {gbp(estimate.estate)} · Basic allowance{" "}
          {gbp(estimate.basic)} · Home allowance {gbp(estimate.residence)}
        </p>
      )}
      <p>
        Unfunded plans are left blank. This treats all projected balances after
        debts as one UK estate.
        {scenario === "descendants" &&
          " The property is the qualifying home and all mortgages reduce its value."}{" "}
        Gifts, transferred allowances, other reliefs and beneficiaries’ income
        tax are excluded.
      </p>
      <p>
        <a className="underline" href={inheritanceSources.overview}>
          40% IHT
        </a>{" "}
        above £325,000 plus up to{" "}
        <a className="underline" href={inheritanceSources.home}>
          £175,000 for an eligible home
        </a>
        , tapered above £2m.{" "}
        <a className="underline" href={inheritanceSources.thresholds}>
          Bands frozen through 5 April 2031
        </a>
        , then assumed to rise with inflation.{" "}
        <a className="underline" href={inheritanceSources.pensions}>
          Unused pension pots
        </a>{" "}
        {deathDate >= "2027-04-06" ? "included" : "excluded"} under the 6 April
        2027 change.
      </p>
    </div>
  );
}
