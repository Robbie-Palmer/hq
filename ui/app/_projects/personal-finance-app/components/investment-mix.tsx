"use client";
import { type HouseholdPlan, investmentMix } from "finance-portfolio";
import {
  type RiskMix,
  RiskMixSchema,
} from "personal-finance-contracts/planner-drafts";
import { type CSSProperties, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";

type Props = {
  plan: HouseholdPlan;
  value?: RiskMix;
  onChange: (value?: RiskMix) => void;
};

function Weight({
  label,
  weight,
  color,
  change,
}: Readonly<{
  label: string;
  weight: number | undefined;
  color: string;
  change: (value: number) => void;
}>) {
  const id = useId();
  return (
    <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
      <span>
        <span className={`inline-block size-2 rounded-full mr-1 ${color}`} />
        {label}
      </span>
      <Input
        id={id}
        type="number"
        required
        min={0}
        max={100}
        step={1}
        value={weight ?? ""}
        onChange={(e) =>
          change(Math.min(100, Math.max(0, Math.round(Number(e.target.value)))))
        }
      />
    </label>
  );
}

function Weights({
  stocks,
  cash,
  unknown,
  update,
}: Readonly<{
  stocks: number;
  cash: number;
  unknown: boolean;
  update: (stocks: number, cash: number) => void;
}>) {
  const bonds = 100 - stocks - cash;
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <Weight
          label="UK stocks (%)"
          color="bg-chart-1"
          weight={unknown ? undefined : stocks}
          change={(n) => update(n, Math.min(cash, 100 - n))}
        />
        <Weight
          label="Gilts (%)"
          color="bg-chart-2"
          weight={unknown ? undefined : bonds}
          change={(n) =>
            update(100 - n - Math.min(cash, 100 - n), Math.min(cash, 100 - n))
          }
        />
        <Weight
          label="Cash (%)"
          color="bg-chart-3"
          weight={unknown ? undefined : cash}
          change={(n) => update(Math.min(stocks, 100 - n), n)}
        />
      </div>
      <div className="px-2">
        <Slider
          min={0}
          max={100}
          step={1}
          value={[stocks, 100 - cash]}
          className="h-7 **:data-[slot=slider-track]:bg-[image:var(--mix)] **:data-[slot=slider-range]:bg-transparent"
          style={
            {
              "--mix": `linear-gradient(to right, var(--chart-1) ${stocks}%, var(--chart-2) ${stocks}% ${100 - cash}%, var(--chart-3) ${100 - cash}%)`,
            } as CSSProperties
          }
          thumbLabels={["Stocks and gilts boundary", "Gilts and cash boundary"]}
          thumbValueTexts={[`${stocks}% stocks`, `${cash}% cash`]}
          onValueChange={([left = 0, right = 100]) => update(left, 100 - right)}
        />
      </div>
    </>
  );
}

function InvestmentMix({ plan, value, onChange }: Readonly<Props>) {
  const rateId = useId();
  const { stockPercent, coverage } = investmentMix(plan.accounts);
  const stocks = value?.stocks ?? stockPercent ?? 0;
  const cash = value?.cash ?? 0;
  const cashRate = value?.cashRate ?? 0;
  const label = stockPercent === undefined ? "Choose a mix" : "From balances";
  const unknown = !value && stockPercent === undefined;
  const update = (nextStocks: number, nextCash: number) =>
    onChange({
      stocks: nextStocks,
      cash: nextCash,
      cashRate: nextCash ? cashRate : 0,
    });
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Investment mix · {value ? "Custom" : label}</strong>
        {value && (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => onChange()}
          >
            Reset mix
          </Button>
        )}
      </div>
      <Weights stocks={stocks} cash={cash} unknown={unknown} update={update} />
      {cash > 0 && (
        <label
          htmlFor={rateId}
          className="flex flex-wrap items-center gap-2 text-xs"
        >
          Historical cash interest before inflation (%/yr)
          <Input
            id={rateId}
            className="w-24"
            type="number"
            step="any"
            min={-10}
            max={100}
            value={cashRate}
            onChange={(e) =>
              onChange({ stocks, cash, cashRate: Number(e.target.value) })
            }
          />
          {(cashRate < -10 || cashRate > 100) && (
            <span>Enter a cash interest rate from −10% to 100%.</span>
          )}
        </label>
      )}
      <MixNote unknown={unknown} coverage={coverage} />
    </fieldset>
  );
}

function useMarketMix(plan: HouseholdPlan, override?: RiskMix) {
  const { stockPercent } = investmentMix(plan.accounts);
  const mix = useMemo(
    () => override ?? { stocks: stockPercent ?? 0, cash: 0, cashRate: 0 },
    [override, stockPercent],
  );
  const ready =
    override === undefined
      ? stockPercent !== undefined
      : RiskMixSchema.safeParse(mix).success;
  return { mix, ready };
}
export function useRetirementMix(plan: HouseholdPlan) {
  const [riskMix, setRiskMix] = useState<RiskMix>();
  const { mix, ready } = useMarketMix(plan, riskMix);
  return {
    mix,
    ready,
    source: useMemo(() => ({ plan, mix }), [plan, mix]),
    editor: <InvestmentMix plan={plan} value={riskMix} onChange={setRiskMix} />,
  };
}

function MixNote({
  unknown,
  coverage,
}: Readonly<{ unknown: boolean; coverage: number | null }>) {
  return (
    <p className="text-xs text-muted-foreground">
      {unknown &&
        "No stock or bond balances identified. Choose weights before running. "}
      {coverage === null && "Applies to future investments. "}
      {!unknown &&
        coverage !== null &&
        coverage < 1 &&
        `Stocks and bonds cover ${Math.floor(coverage * 100)}% of opening investments. `}
      The simulation applies this mix to investments and pensions. Cash here
      earns a fixed rate inside those investments. Separate cash accounts keep
      their own rates.
    </p>
  );
}
