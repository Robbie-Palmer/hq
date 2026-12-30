import { Button } from "@hq/ui/button";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { useState } from "react";
import type { protectionScenarios } from "../domain/protection";
import type { SelectedResult as Results } from "../domain/protectionStudy";
import { formatAccountCurrency } from "../lib";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { compact, gbp, monthLabel } from "./tradeoff-fields";

type Paths = ReturnType<typeof protectionScenarios>;
type Props = Readonly<{
  result: Results;
  paths: Paths;
  apply: (s: HouseholdScenario) => void;
}>;
const series = [
  { id: "without", label: "Self-insure", color: planningSeriesColor(1) },
  { id: "excluded", label: "Claim excluded", color: planningSeriesColor(2) },
  { id: "withCover", label: "With cover", color: planningSeriesColor(0) },
] as const;
const money = (n: number) => formatAccountCurrency(n, "GBP");

function chartWindow(
  result: Results,
  paths: Paths,
  range: [number, number] | null,
  metric: "accessible" | "netWorth",
) {
  const dates = result.base.path.map((row) => row.date);
  const incident = dates.indexOf(paths.date);
  const [start, end] = planningDateWindow(
    dates.length,
    range ?? [
      Math.max(0, incident - 3),
      incident +
        Math.max(
          12,
          paths.lossMonths + 3,
          dates.indexOf(paths.lumpDate ?? "") - incident + 3,
        ),
    ],
  );
  const data = result.base.path.slice(start, end + 1).map((_, index) => {
    const time = start + index;
    return {
      time,
      without: result.without.path[time]?.[metric],
      withCover: result.withCover.path[time]?.[metric],
      excluded: result.excluded.path[time]?.[metric],
    };
  });
  return { dates, incident, start, end, data };
}
function ProtectionChart({ result, paths }: Pick<Props, "result" | "paths">) {
  const [metric, setMetric] = useState<"accessible" | "netWorth">("accessible");
  const [range, setRange] = useState<[number, number] | null>(null);
  const { dates, incident, start, end, data } = chartWindow(
    result,
    paths,
    range,
    metric,
  );
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap gap-1">
        {(["accessible", "netWorth"] as const).map((key) => (
          <Button
            key={key}
            size="sm"
            variant={metric === key ? "secondary" : "ghost"}
            aria-pressed={metric === key}
            onClick={() => setMetric(key)}
          >
            {key === "accessible"
              ? "Accessible assets less borrowing"
              : "Net worth"}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {series.map(({ id, label, color }) => (
          <span key={id} className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: color }}
            />
            {label}
          </span>
        ))}
        <span>Incident · {monthLabel(paths.date)}</span>
      </div>
      <PlanningSeriesChart
        label="Insurance outcomes over time"
        data={data}
        series={series}
        timeLabel={(i) => monthLabel(dates[i] ?? null)}
        formatValue={compact}
        formatTooltipValue={gbp}
        selected={incident >= start && incident <= end ? incident : undefined}
      />
      <PlanningDateRange
        name="Insurance comparison"
        dates={dates}
        range={[start, end]}
        onChange={setRange}
      />
    </div>
  );
}

function payoutStatus(paths: Paths) {
  if (paths.expired) return "The incident falls after cover ends.";
  if (!paths.benefits)
    return "No payout with these amounts and dates. Check the waiting period, term and benefit limit.";
  return null;
}

function Payout({ paths: p }: Readonly<{ paths: Paths }>) {
  return (
    <div className="space-y-1">
      <p className="font-semibold">
        {money(p.benefits)} in net benefits for {money(p.premiums)} of premiums
        on the claim path
      </p>
      {p.sickness && (
        <p>
          Statutory support across the absence · {money(p.sickness.ssp)} SSP +{" "}
          {money(p.sickness.esa)} ESA − {money(p.sickness.tax)} income tax ={" "}
          {money(p.sickness.net)} net, with or without cover.
        </p>
      )}
      <p className="text-muted-foreground">
        {payoutStatus(p)}
        {p.lumpDate && <>Lump sum due {monthLabel(p.lumpDate)}. </>}
        {p.firstPayment && p.lastPayment && (
          <>
            {p.paid} × {money(p.net)} after tax {p.paid === 1 ? "in" : "from"}{" "}
            {monthLabel(p.firstPayment)}
            {p.paid > 1 && <> to {monthLabel(p.lastPayment)}</>}.
          </>
        )}
      </p>
    </div>
  );
}

function RetirementImpact({
  result: r,
  paths: p,
}: Pick<Props, "result" | "paths">) {
  const diff = r.withCover.atRetirement - r.without.atRetirement;
  const change = r.noIncident.atRetirement - r.base.atRetirement;
  const difference =
    Math.abs(diff) < 0.5
      ? "unchanged compared with self-insuring"
      : gbp(Math.abs(diff)) + direction(diff) + " than self-insuring";
  return (
    <div className="space-y-1 border-t pt-3">
      <h4 className="font-semibold">
        At planned retirement · {monthLabel(r.stop)}
      </h4>
      <p>
        With cover, projected net worth is <strong>{difference}</strong>
        {Math.abs(diff) < 0.5 ? " to the nearest pound" : ""}.
      </p>
      <p className="text-xs text-muted-foreground">
        Without an incident, premiums total {money(p.fullPremiums)} over the
        modelled term. Paying them changes retirement net worth by {gbp(change)}{" "}
        compared with your original plan.
      </p>
    </div>
  );
}

function direction(value: number) {
  return value > 0 ? " higher" : " lower";
}

function Outcomes({ result, paths, apply }: Props) {
  return (
    <div className="grid divide-y rounded-md border md:grid-cols-3 md:divide-x md:divide-y-0">
      {series.map(({ id, label, color }) => {
        const row = result[id];
        return (
          <div key={id} className="min-w-0 space-y-2 p-3">
            <h4 className="flex items-center gap-2 font-semibold">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: color }}
              />
              {label}
            </h4>
            <p className="font-medium">
              {row.shortfall
                ? `First shortfall ${monthLabel(row.shortfall)}`
                : `Covered to ${monthLabel(result.end)}`}
            </p>
            <dl className="text-xs">
              {(
                [
                  ["Peak borrowing", row.peakDebt],
                  ["Net worth at retirement", row.atRetirement],
                  ["Pension bridge gap", row.bridgeGap],
                  ["Final net worth", row.netWorth],
                ] as const
              ).map(([name, n]) => (
                <div
                  key={name}
                  className="flex flex-wrap justify-between gap-x-2 py-1"
                >
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd>{gbp(n)}</dd>
                </div>
              ))}
            </dl>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Use ${label} as new scenario`}
              onClick={() => apply(paths[id])}
            >
              Use as new scenario
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export function ProtectionResults({ result, paths, apply }: Props) {
  return (
    <section
      aria-label="Protection outcomes"
      className="min-w-0 space-y-4 border-t pt-4 tabular-nums"
    >
      <Payout paths={paths} />
      <ProtectionChart {...{ result, paths }} />
      <RetirementImpact {...{ result, paths }} />
      <Outcomes {...{ result, paths, apply }} />
      {Object.values(result).some(
        (o) => typeof o === "object" && o.skippedTransfer,
      ) && (
        <p className="text-xs">
          Some scheduled transfers could not be made in full. Check the ledger
          for each outcome.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Self-insuring leaves the premiums in your plan. An excluded claim pays
        nothing. Check the policy wording yourself. A new scenario copies the
        resulting time off, costs and receipts. Save your quote first to keep
        it.
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => apply(paths.noIncident)}
      >
        Try premiums without an incident
      </Button>
    </section>
  );
}
