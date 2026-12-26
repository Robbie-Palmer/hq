import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { lifeTableSource } from "finance-portfolio";
import { useId, useState } from "react";
import type { Output } from "../domain/comparisonTasks";
import { quoteLabel, quotes, type Study } from "../domain/insuranceOptions";
import { ageInMonth } from "../domain/profileAge";
import type { Cover } from "../domain/protection";
import { riskModel } from "../domain/retirementRisk";
import { monthAt, monthDistance } from "../domain/workSpending";
import { useMarketMix } from "./investment-mix";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { compact, gbp, monthLabel, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

export type InsuranceRun = ReturnType<typeof useComparison<"insuranceRisk">>;
type Comparisons = Output<"quotes">;
const metrics = [
  "Available",
  "Net worth",
  "Premium cost",
  "Time off",
  "Incident age",
  "Retirement delay",
] as const;
type Metric = (typeof metrics)[number];

const isSensitivity = (m: Metric) =>
  m === "Incident age" || m === "Time off" || m === "Retirement delay";
function sensitivityValue(
  value: Output<"sensitivities">["byDate"][number]["values"][number],
  delay: boolean,
) {
  if (!delay) return value.loss;
  return value.delay === -1 ? 6 : value.delay;
}

function comparisonValue(
  metric: Metric,
  pathIndex: number,
  quoteIndex: number,
  result: Comparisons,
  paths: Comparisons["without"][],
) {
  if (metric !== "Premium cost") {
    const key = metric === "Available" ? "accessible" : "netWorth";
    return paths[quoteIndex]!.path[pathIndex]![key];
  }
  if (quoteIndex === 0) return 0;
  return (
    result.base.path[pathIndex]!.netWorth -
    result.comparisons[quoteIndex - 1]!.noIncident.path[pathIndex]!.netWorth
  );
}
function curves(
  result: Comparisons,
  metric: Metric,
  study: Output<"sensitivities"> | undefined,
  birth?: string,
) {
  const dates = result.base.path.map((r) => r.date);
  const lines = [
    { label: "Self-insure" },
    ...result.comparisons.filter((c) => c.indices.length === 1),
  ].map(({ label }, i) => ({
    id: "q" + i,
    color: planningSeriesColor(i),
    label,
    dot: isSensitivity(metric),
  }));
  const point = (time: number, values: number[]) => ({
    time,
    ...Object.fromEntries(values.map((v, i) => ["q" + i, v])),
  });
  if (study && isSensitivity(metric)) {
    const duration = metric === "Time off";
    const delay = metric === "Retirement delay";
    const first = study.byDate[0]?.date ?? result.stop;
    const data = duration
      ? study.byDuration.map((d) =>
          point(
            d.months,
            d.values.map((v) => v.loss),
          ),
        )
      : study.byDate.map((d) =>
          point(
            monthDistance(first, d.date),
            d.values.map((v) => sensitivityValue(v, delay)),
          ),
        );
    return {
      data,
      lines,
      label: (t: number) => {
        if (duration) return t + " mo";
        const date = monthAt(first, t);
        return (
          monthLabel(date) + (birth ? " · age " + ageInMonth(birth, date) : "")
        );
      },
      delay,
    };
  }
  const paths = [
    result.without,
    ...result.comparisons
      .filter((c) => c.indices.length === 1)
      .map((c) => c.withCover),
  ];
  const data = dates.map((_, i) =>
    point(
      i,
      paths.map((_, j) => comparisonValue(metric, i, j, result, paths)),
    ),
  );
  return {
    lines,
    data,
    label: (t: number) => monthLabel(dates[t] ?? null),
    delay: false,
  };
}
const caption: Record<Metric, string> = {
  Available:
    "Accessible assets less borrowing, assuming each covered claim pays.",
  "Net worth":
    "Household wealth including pensions and property, after borrowing.",
  "Premium cost":
    "Net worth given up by paying premiums if nothing happens, including missed growth.",
  "Time off":
    "Loss of net worth at planned retirement by months off, capped at retirement.",
  "Incident age":
    "Loss of retirement wealth by incident month. Negative values mean the payout exceeded the loss.",
  "Retirement delay":
    "First funded option at the planned date or 1, 3 or 5 years later. A cross means no tested delay worked or could be tested. Only final roles still active can continue.",
};

const year = (n: number) => (n === 6 ? "×" : n + " yr");
function SeriesPlot({
  metric,
  input,
  result,
  study,
}: Readonly<{
  metric: Metric;
  input: Study;
  result: Comparisons;
  study?: Output<"sensitivities">;
}>) {
  const [range, setRange] = useState<[number, number] | null>(null);
  const { lines, data, label, delay } = curves(
    result,
    metric,
    study,
    input.birth,
  );
  const dates = result.base.path.map((r) => r.date);
  const [first, last] = planningDateWindow(dates.length, range);

  return (
    <>
      <div className="flex flex-wrap gap-3 text-xs">
        {lines.map((l) => (
          <span className="flex items-center gap-1" key={l.id}>
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: l.color }}
            />
            {l.label}
          </span>
        ))}
      </div>
      <PlanningSeriesChart
        label="Provider comparison"
        data={isSensitivity(metric) ? data : data.slice(first, last + 1)}
        series={lines}
        timeLabel={label}
        formatValue={delay ? year : compact}
        formatTooltipValue={delay ? year : gbp}
        selected={
          isSensitivity(metric)
            ? undefined
            : dates.indexOf(input.policy.incident.slice(0, 7) + "-01")
        }
      />
      {!isSensitivity(metric) && (
        <PlanningDateRange
          dates={dates}
          name="Provider comparison"
          range={[first, last]}
          onChange={setRange}
        />
      )}
    </>
  );
}
function OverlayChart({
  result,
  input,
}: Readonly<{
  result: Comparisons;
  input: Study;
}>) {
  const [metric, setMetric] = useState<Metric>("Available");
  const trial = useComparison(input.s, "sensitivities");
  const sensitivity = isSensitivity(metric);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {metrics
          .filter((m) => m !== "Time off" || input.policy.type !== "Life")
          .map((m) => (
            <Button
              size="sm"
              key={m}
              aria-pressed={metric === m}
              variant={metric === m ? "secondary" : "ghost"}
              onClick={() => {
                setMetric(m);
                if (isSensitivity(m) && !trial.pending && !trial.result)
                  void trial.run(input);
              }}
            >
              {m === "Incident age" && !input.birth ? "Incident date" : m}
            </Button>
          ))}
      </div>
      <p className="text-xs text-muted-foreground">{caption[metric]}</p>
      {sensitivity && !trial.result ? (
        <output>{trial.status}</output>
      ) : (
        <SeriesPlot
          metric={metric}
          input={input}
          result={result}
          study={trial.result}
        />
      )}
    </div>
  );
}
function priceRows(result: Comparisons, input: Study) {
  const list = quotes(input.policy);
  const recurring =
    input.policy.type !== "Life" && input.policy.type !== "Critical illness";
  const bare = result.without.path;
  const start = bare.findIndex(
    (r) => r.date.slice(0, 7) === input.policy.incident.slice(0, 7),
  );
  const opening = bare[start - 1]?.accessible ?? 0;
  const rows = list.map((q, i) => {
    const wait = recurring ? q.wait : (q.lumpDelay ?? 0);
    const trough = Math.min(
      opening,
      ...bare.slice(start, start + wait).map((r) => r.accessible),
    );
    return {
      name: quoteLabel(q, i),
      wait,
      values: [q.premium, result.comparisons[i]!.benefits, opening - trough],
    };
  });
  return rows;
}
function PriceAndCover({
  result,
  input,
}: Readonly<{
  result: Comparisons;
  input: Study;
}>) {
  const rows = priceRows(result, input);
  return (
    <details className="border-y py-2">
      <summary className="cursor-pointer">
        Premiums, payouts and savings needed during the wait
      </summary>
      <div className="grid gap-4 py-3 text-xs sm:grid-cols-3">
        {[
          "Monthly premium",
          "Total net payout",
          "Fall in accessible wealth while waiting",
        ].map((label, i) => {
          const max = Math.max(1, ...rows.map((r) => r.values[i]!));
          return (
            <div key={label} className="min-w-0 space-y-2">
              <strong>{label}</strong>
              {rows.map((r, j) => (
                <div key={r.name}>
                  <div className="flex justify-between gap-1">
                    <span className="truncate">{r.name}</span>
                    <span className="shrink-0">
                      {i === 2 ? r.wait + " mo · " : ""}
                      {gbp(r.values[i]!)}
                    </span>
                  </div>
                  <div className="h-1.5 rounded bg-muted">
                    <div
                      className="h-full rounded"
                      style={{
                        width: (100 * r.values[i]!) / max + "%",
                        backgroundColor: planningSeriesColor(j + 1),
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Each scale starts at £0. The wait shows the largest drop from the month
        before the incident without cover, including any borrowing and market
        movement.
      </p>
    </details>
  );
}
function QuoteOutcomes({
  result,
  index,
  pick,
}: Readonly<{
  result: Comparisons;
  index: number;
  pick: (i: number) => void;
}>) {
  return (
    <div className="divide-y text-xs tabular-nums">
      {result.comparisons.map((c) => {
        const i = c.indices[0]!,
          single = c.indices.length === 1;
        return (
          <div
            key={c.label}
            className="grid gap-1 py-2 sm:grid-cols-[1fr_2fr_auto] sm:items-center"
          >
            <strong className="break-words">
              {c.label} · £{c.premium.toFixed(2)}/mo
            </strong>
            <div>
              {gbp(c.benefits)} paid · {gbp(c.withCover.peakDebt)} peak debt ·{" "}
              {gbp(c.withCover.atRetirement)} at retirement
              <p className="text-muted-foreground">
                Excluded claim · {gbp(c.excluded.peakDebt)} peak debt. No
                incident · {gbp(c.premiums)} in premiums.
              </p>
            </div>
            {single && (
              <Button
                size="sm"
                variant={i === index ? "secondary" : "outline"}
                onClick={() => pick(i)}
                aria-pressed={i === index}
              >
                Details {String.fromCodePoint(65 + i)}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function InsuranceCharts({
  result,
  input,
  pick,
  index,
}: Readonly<{
  result: Comparisons;
  input: Study;
  pick: (i: number) => void;
  index: number;
}>) {
  const bare = result.without;
  const visible = bare.path.filter(
    (r) => r.date.slice(0, 7) >= input.start.slice(0, 7),
  );
  const floor = visible.reduce(
    (a, b) => (a.accessible < b.accessible ? a : b),
    visible[0]!,
  );
  const shortlist = result.comparisons
    .filter((c) => !c.withCover.shortfall)
    .sort((a, b) => a.premiums - b.premiums);
  return (
    <section
      aria-label="Household protection gap"
      className="space-y-3 border-y py-4 text-sm"
    >
      <h4 className="text-base font-medium">
        {bare.shortfall
          ? "Without new cover, spending first falls short in " +
            monthLabel(bare.shortfall)
          : "Savings cover this incident through " + monthLabel(result.end)}
      </h4>
      <p>
        Lowest accessible balance after borrowing{" "}
        <strong>{gbp(floor.accessible)}</strong> in {monthLabel(floor.date)}.{" "}
        {bare.shortfall &&
          (shortlist[0]
            ? shortlist[0].label +
              " closes the gap for the lowest total premiums tested if paid."
            : "No tested option closes every gap.")}
      </p>
      <PriceAndCover result={result} input={input} />
      <QuoteOutcomes result={result} index={index} pick={pick} />
      <OverlayChart result={result} input={input} />
    </section>
  );
}

type Risk = Output<"insuranceRisk">;
export function riskHeadline(r: Risk) {
  if (!r.best)
    return (
      "No tested option kept shortfall frequency at or below " +
      r.maxRisk +
      "%."
    );
  return (
    r.best.label +
    " had the lowest average premiums among options at or below " +
    r.maxRisk +
    "% shortfalls (" +
    r.best.failures +
    " of " +
    r.trials +
    " trials)." +
    (r.incidents < 20
      ? " Few incidents were sampled. Check a fixed incident too."
      : "")
  );
}
function RetirementDistribution({
  row,
  r,
}: Readonly<{
  row: Risk["rows"][number];
  r: Risk;
}>) {
  return (
    <>
      <div className="flex h-2 overflow-hidden rounded">
        {row.delays.map((n, i) => (
          <span
            key={retirementLabels[i]}
            style={{
              width: (100 * n) / r.trials + "%",
              backgroundColor: i === 4 ? "#dc5353" : planningSeriesColor(i),
            }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs">
        {row.delays.map((n, i) => (
          <span key={retirementLabels[i]}>
            <span
              style={{
                color: i === 4 ? "#dc5353" : planningSeriesColor(i),
              }}
            >
              ●
            </span>{" "}
            {retirementLabels[i]} {((100 * n) / r.trials).toFixed(1)}%
          </span>
        ))}
      </div>
    </>
  );
}
const retirementLabels = [
  "Planned",
  "+1 yr",
  "+3 yr",
  "+5 yr",
  "Unfunded / unavailable",
] as const;

function RiskResults({ r }: Readonly<{ r: Risk }>) {
  return (
    <div className="space-y-3 border-t pt-3 text-sm tabular-nums">
      <h4 className="font-semibold">{riskHeadline(r)}</h4>
      <p>
        One incident occurred in {r.incidents} of {r.trials} simulations. The
        assumed chance before stopping work is{" "}
        {(100 * r.probability).toFixed(1)}%.{" "}
        {r.incidents < 20 &&
          "Too few incidents to estimate rare losses reliably. Check the fixed incident above."}
      </p>
      <p className="text-xs text-muted-foreground">
        First funded retirement tested · planned, +1, +3, +5 years, then still
        unfunded or unavailable. Only final roles in work can continue. A
        shortfall means borrowing was needed at any time through the end of the
        forecast.
      </p>
      <div className="divide-y">
        {r.rows.map((row) => (
          <div key={row.label} className="space-y-1 py-3">
            <div className="flex flex-wrap justify-between gap-1">
              <b>{row.label}</b>
              <span>
                {row.risk.toFixed(1)}% shortfall · {row.depleted.toFixed(1)}%
                exhausted accessible assets
              </span>
            </div>
            <RetirementDistribution row={row} r={r} />
            <p className="text-xs">
              Average premiums {gbp(row.cost)} · payouts {gbp(row.paid)} ·
              present value of payouts {gbp(row.pv)}
            </p>
            <p className="text-xs">
              Retirement wealth loss vs no incident and no policy · mean{" "}
              {gbp(row.loss)} · worst 5% average {gbp(row.tail)}
            </p>
          </div>
        ))}
      </div>
      {r.rows.some((row) => row.skipped) && (
        <p>Some scheduled transfers could not be made in full.</p>
      )}
      <p className="text-xs text-muted-foreground">
        These frequencies depend on your assumptions. A negative loss is a gain.
        Small differences can be sampling noise. Review wording before relying
        on a payout.
      </p>
    </div>
  );
}
function Percent({
  label,
  value,
  onChange,
}: Readonly<{
  label: string;
  value?: number;
  onChange: (v: number | undefined) => void;
}>) {
  const id = useId();
  return (
    <label htmlFor={id} className="grid gap-1 text-xs">
      {label}
      <Input
        id={id}
        type="number"
        step="any"
        min={0}
        max={100}
        placeholder="Enter %"
        value={value ?? ""}
        onChange={(e) =>
          onChange(
            e.target.value === ""
              ? undefined
              : Math.max(0, Math.min(100, Number(e.target.value))),
          )
        }
      />
    </label>
  );
}

type Assumptions = Readonly<{ p: Cover; change: (v: Cover) => void }>;
function IncidentChances({
  p,
  birth,
  change,
}: Assumptions & Readonly<{ birth?: string }>) {
  return (
    <>
      {p.type === "Life" && (
        <label className="grid gap-1 text-xs">
          <span>Annual mortality source</span>
          <select
            className={selection}
            value={p.mortality ?? ""}
            onChange={(e) =>
              change({
                ...p,
                mortality: (e.target.value as Cover["mortality"]) || undefined,
              })
            }
          >
            <option value="">Manual</option>
            {(["Male", "Female"] as const).map((k) => (
              <option key={k} disabled={!birth} value={k}>
                ONS · {k}
              </option>
            ))}
          </select>
        </label>
      )}
      {(!p.mortality || p.type !== "Life") && (
        <Percent
          label="Annual incident chance (%)"
          value={p.incidence}
          onChange={(incidence) => change({ ...p, incidence })}
        />
      )}
      {p.type !== "Life" && (
        <Percent
          label="Monthly return to work chance (%)"
          value={p.recovery ?? 0}
          onChange={(recovery) => change({ ...p, recovery })}
        />
      )}
      {p.type === "Life" && (
        <p className="text-xs">
          <a href={lifeTableSource} className="underline">
            ONS UK 2025 period rates
          </a>{" "}
          by age and sex, held fixed.{" "}
          {birth
            ? "Population estimates only."
            : "Set birth month in Settings to use them."}
        </p>
      )}
    </>
  );
}
function RiskTargets({ p, change }: Assumptions) {
  return (
    <>
      {quotes(p).map((q, i) => (
        <Percent
          key={quoteLabel(q, i)}
          label={quoteLabel(q, i) + " · claim excluded (%)"}
          value={q.declinedPercent}
          onChange={(declinedPercent) =>
            change(
              i
                ? {
                    ...p,
                    alternatives: p.alternatives?.map((a, j) =>
                      i === j + 1 ? { ...a, declinedPercent } : a,
                    ),
                  }
                : { ...p, declinedPercent },
            )
          }
        />
      ))}
      <Percent
        label="Maximum shortfall risk (%)"
        value={p.maxRisk ?? 5}
        onChange={(maxRisk) => change({ ...p, maxRisk })}
      />
      <Percent
        label="Real discount rate for payouts (0–30%)"
        value={p.discount ?? 0}
        onChange={(discount) =>
          change({ ...p, discount: Math.min(30, discount ?? 0) })
        }
      />
    </>
  );
}
export function InsuranceSimulation({
  input,
  change,
  run,
}: Readonly<{
  input: Study;
  change: (v: Cover) => void;
  run: InsuranceRun;
}>) {
  const { s, policy: p, plan, birth } = input;
  const { mix, ready } = useMarketMix(plan, s.riskMix);
  const [trials, setTrials] = useState(100);
  return (
    <details className="space-y-3 border-t pt-3">
      <summary className="cursor-pointer font-medium">
        Simulate risk and find the lowest-cost option
      </summary>
      <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
        <IncidentChances p={p} birth={birth} change={change} />
        <RiskTargets change={change} p={p} />
        <label className="grid gap-1 text-xs">
          <span>Market paths</span>
          <select
            value={trials}
            className={selection}
            onChange={(e) => {
              run.reset();
              setTrials(Number(e.target.value));
            }}
          >
            {[100, 500, 2000].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        One possible incident before this person stops work. Each path uses the
        same timing, recovery, exclusion draw and five-year market blocks across
        quotes. Months off is the maximum. A 0% recovery assumption uses the
        full absence. Enter hypothetical exclusion rates, not insurer-wide
        claims statistics. Money amounts stay constant after inflation.
        Simulations use {riskModel}.
      </p>
      {!ready && <p>Choose an investment mix in Results to run simulations.</p>}
      <Button
        size="sm"
        disabled={!ready}
        onClick={() =>
          run.pending ? run.reset() : void run.run({ ...input, mix, trials })
        }
      >
        {run.pending ? "Cancel simulation" : "Simulate policies"}
      </Button>
      {run.status && <output>{run.status}</output>}
      {run.result && <RiskResults r={run.result} />}
    </details>
  );
}
