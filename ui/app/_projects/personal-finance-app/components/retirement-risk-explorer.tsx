"use client";

import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Currency } from "../domain/currency";
import type { RetirementProjectionRangeComparison } from "../domain/retirementProjectionRange";
import {
  type Experiment,
  type RiskPlan,
  retirementRiskPlan,
  riskModel,
} from "../domain/retirementRisk";
import { useRetirementMix } from "./investment-mix";
import { RetirementHeatmap } from "./retirement-heatmap";
import { RetirementRiskResults } from "./retirement-risk-results";
import { UKMarketSources } from "./uk-market-sources";
import { useComparison } from "./use-comparison";

function Sources({ plan }: Readonly<{ plan: RiskPlan }>) {
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer text-foreground">
        How the model works · {riskModel}
      </summary>
      <div className="mt-2 space-y-2">
        <p>
          At retirement the same UK mix replaces investment and pension returns.
          Cash and property keep their plan rates. UK total returns include
          income, rebalance annually and use UK CPI to measure purchasing power
          in GBP.
        </p>
        <p>
          Each historical year supplies 12 equal compound monthly returns. The
          last year can be partial. Monthly timing within each year is
          approximate. Reversing the same months isolates the effect of return
          order while keeping your cash flows in place.
        </p>
        <p>
          Simulations draw whole years independently with replacement. Stocks,
          gilts and inflation stay paired. This loses multi-year trends and
          cannot capture shocks outside the sample. Your choice of mix, spending
          cuts and end date affects how many paths cover spending.
        </p>
        <p>
          Recurring spending grows by{" "}
          {(100 * (plan.annualSpendingGrowth ?? 0)).toFixed(1)}% a year before
          cuts. We convert historical real returns to projected pounds using the
          plan’s inflation rate, then subtract its annual investment fee. The
          spending cut follows a negative historical real return before fees.
          Access dates, dated bills and withdrawal charges still apply.
        </p>
        <UKMarketSources />
      </div>
    </details>
  );
}

function readExperiment(data: FormData): Experiment {
  if (data.get("mode") === "replay") return { kind: "replay" };
  if (data.has("control"))
    return {
      kind: "simulation",
      trials: 1,
      cut: 0,
      seed: 0,
      usePlanReturns: true,
    };
  return {
    kind: "simulation",
    trials: Number(data.get("trials")),
    cut: Number(data.get("cut")) / 100,
    seed: Number(data.get("seed")),
    usePlanReturns: false,
  };
}

function MarketInputs({ visible }: Readonly<{ visible: boolean }>) {
  const prefix = useId();
  return (
    <>
      {(
        [
          ["trials", "Trials", 200, 10, 1000],
          ["seed", "Seed", 42, 0, 4294967295],
          ["cut", "Spending cut (%)", 10, 0, 100],
        ] as const
      ).map(([name, label, initial, min, max]) => {
        const id = `${prefix}-${name}`;
        return (
          <label
            key={id}
            htmlFor={id}
            className={visible ? "grid gap-1" : "hidden"}
          >
            {label}
            <Input
              className="w-28"
              id={id}
              name={name}
              type="number"
              defaultValue={initial}
              min={min}
              max={max}
              required
              disabled={!visible}
            />
          </label>
        );
      })}
    </>
  );
}

function experimentDescription(simulate: boolean, control: boolean) {
  if (!simulate)
    return "Compare historical returns with the same months in reverse order.";
  if (control)
    return "Check the original forecast with one path and no market variation or spending cuts.";
  return "Compare planned spending with a cut for 12 months after each losing year. Dated bills stay unchanged.";
}

type OptionProps = Readonly<{
  ready: boolean;
  pending: boolean;
  cancel: () => void;
}>;
function Options({ pending, cancel, ready }: OptionProps) {
  const [simulate, setSimulate] = useState(false);
  const [control, setControl] = useState(false);
  return (
    <>
      <fieldset disabled={pending} className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1">
          <span>Experiment</span>
          <select
            name="mode"
            className="h-9 rounded-md border bg-background px-2"
            value={simulate ? "simulation" : "replay"}
            onChange={(event) =>
              setSimulate(event.target.value === "simulation")
            }
          >
            <option value="replay">Replay history</option>
            <option value="simulation">Simulate returns</option>
          </select>
        </label>

        <MarketInputs visible={simulate && !control} />
        {simulate && (
          <label className="flex items-center gap-2 py-2">
            <input
              type="checkbox"
              name="control"
              checked={control}
              onChange={(e) => setControl(e.target.checked)}
            />
            <span>Use plan returns only</span>
          </label>
        )}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        {experimentDescription(simulate, control)}
      </p>
      {pending ? (
        <Button key="cancel" type="button" variant="outline" onClick={cancel}>
          Cancel
        </Button>
      ) : (
        <Button
          key="run"
          type="submit"
          size="sm"
          disabled={!ready && !(simulate && control)}
        >
          {simulate ? "Run simulation" : "Replay history"}
        </Button>
      )}
    </>
  );
}

function studySummary(count: number, elapsed: number) {
  const unit = count === 1 ? "path" : "paths";
  return `${count} ${unit} in ${Math.round(elapsed)} ms`;
}

export function RetirementRiskExplorer({
  plan,
  currency,
  input,
}: Readonly<{
  plan: RiskPlan;
  currency: Currency;
  input?: RetirementProjectionRangeComparison["stopSearch"];
}>) {
  const { mix, ready, editor, source } = useRetirementMix(plan);
  const {
    result: study,
    status,
    pending,
    reset,
    run,
  } = useComparison(source, "risk");
  if (currency !== "GBP")
    return (
      <p>
        UK retirement replays and simulations need a GBP plan. No exchange rate
        path is available for {currency}.
      </p>
    );
  return (
    <section className="min-w-0 space-y-3 text-sm" aria-label="Retirement risk">
      <h3 className="font-semibold">Would spending survive a bad start?</h3>
      {editor}
      <form
        className="space-y-3"
        onChange={reset}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const experiment = readExperiment(data);
          if (
            !ready &&
            !(experiment.kind === "simulation" && experiment.usePlanReturns)
          )
            return;
          void run({ plan, mix, experiment });
        }}
      >
        <Options ready={ready} pending={pending} cancel={reset} />
      </form>
      <output aria-label="Risk study" className="text-xs text-muted-foreground">
        {study ? studySummary(study.pairs.length, study.elapsed) : status}
      </output>
      {study && <RetirementRiskResults study={study} />}
      <Sources plan={plan} />
      {input && (
        <RetirementHeatmap input={input} source={source} ready={ready} />
      )}
    </section>
  );
}

type PanelProps = Readonly<{
  comparison: Pick<
    RetirementProjectionRangeComparison,
    "centralForecast" | "workChangeDate" | "stopSearch"
  >;
  currency: Currency;
}>;

export function RetirementRiskPanel({ comparison, currency }: PanelProps) {
  const [open, setOpen] = useState(false);
  const { centralForecast, workChangeDate } = comparison;
  const plan = useMemo(
    () =>
      open
        ? retirementRiskPlan(
            centralForecast.scenario,
            centralForecast.assumption,
            workChangeDate,
          )
        : undefined,
    [open, centralForecast, workChangeDate],
  );
  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="min-w-0 space-y-3"
    >
      <summary className="cursor-pointer text-sm font-medium">
        Replay UK markets and simulate retirement
      </summary>
      {plan && (
        <RetirementRiskExplorer
          plan={plan}
          currency={currency}
          input={comparison.stopSearch}
        />
      )}
    </details>
  );
}
