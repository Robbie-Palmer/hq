"use client";
import { format, parseISO } from "date-fns";
import type { HouseholdPlan } from "finance-portfolio";
import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Grid } from "../domain/retirementGrid";
import type { RetirementStopSearchInput } from "../domain/retirementProjectionRange";
import { riskModel } from "../domain/retirementRisk";
import { formatCurrency, formatCurrencyAxisTick } from "../lib/presentation";
import { useComparison } from "./use-comparison";

type Props = Readonly<{
  source: { plan: HouseholdPlan; mix: RiskMix };
  ready: boolean;
  input: RetirementStopSearchInput;
}>;
const monthLabel = (date: string) => format(parseISO(date), "MMM yyyy");
function CompareButton({
  label,
  disabled,
  comparison,
}: Readonly<{
  label: string;
  disabled?: boolean;
  comparison: Pick<
    ReturnType<typeof useComparison>,
    "pending" | "status" | "reset"
  >;
}>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {comparison.pending ? (
        <Button
          key="cancel"
          type="button"
          size="sm"
          variant="outline"
          onClick={comparison.reset}
        >
          Cancel
        </Button>
      ) : (
        <Button key="run" type="submit" size="sm" disabled={disabled}>
          {label}
        </Button>
      )}
      <output aria-label="Retirement grid">{comparison.status}</output>
    </div>
  );
}

type Field = [
  name: "gridAnnual" | "gridTrials" | "gridInterval" | "gridSeed",
  label: string,
  value: number | undefined,
  min?: number,
  max?: number,
];
function Fields({ fields }: Readonly<{ fields: Field[] }>) {
  const prefix = useId();

  return fields.map(([name, label, value, min = 1, max = 10_000_000]) => {
    const id = `${prefix}-${name}`;
    return (
      <label key={name} htmlFor={id} className="grid min-w-0 gap-1 text-xs">
        {label}
        <Input
          id={id}
          name={name}
          type="number"
          required
          min={min}
          max={max}
          defaultValue={value}
        />
      </label>
    );
  });
}

function heatColour(share: number) {
  if (share >= 0.9) return "bg-teal-700 text-white";
  if (share >= 0.7) return "bg-teal-200 text-teal-950";
  if (share >= 0.5) return "bg-amber-200 text-amber-950";
  if (share >= 0.25) return "bg-rose-200 text-rose-950";
  return "bg-rose-800 text-white";
}

function FundingGrid({ grid }: Readonly<{ grid: Grid }>) {
  const [cell, setCell] = useState({ row: 2, col: grid.selectedIndex });
  const { columns, budgets, trials } = grid;
  const selected = columns[cell.col];
  const count = selected?.counts[cell.row];
  return (
    <div className="space-y-2 overflow-x-auto">
      <table className="w-full min-w-[24rem] table-fixed border-separate text-center text-xs tabular-nums">
        <caption className="mb-2 text-left">
          Share of paths funded at each retirement date
        </caption>
        <GridHeader grid={grid} />
        <tbody>
          {budgets.map((annual, row) => (
            <tr key={annual}>
              <th scope="row" className="text-left">
                {formatCurrencyAxisTick(annual, "GBP")}
              </th>
              {columns.map(({ retirementDate, counts }, col) => {
                const share = (counts[row] ?? 0) / trials;
                return (
                  <td key={retirementDate}>
                    <button
                      className={`min-h-10 w-full rounded-sm font-medium focus-visible:outline-2 aria-pressed:ring-2 aria-pressed:ring-foreground ${heatColour(share)}`}
                      type="button"
                      aria-pressed={row === cell.row && col === cell.col}
                      aria-label={`${monthLabel(retirementDate)}, ${formatCurrency(annual, "GBP")} per year, ${counts[row]} of ${trials} funded`}
                      onClick={() => setCell({ row, col })}
                    >
                      {Number((share * 100).toFixed(1))}%
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {selected && (
        <p aria-live="polite">
          <strong>
            {monthLabel(selected.retirementDate)} ·{" "}
            {formatCurrency(budgets[cell.row] ?? 0, "GBP")}/yr
          </strong>{" "}
          covered in {count} of {trials} paths.
        </p>
      )}
    </div>
  );
}

export function RetirementHeatmap({ source, input, ready }: Props) {
  const { plan, mix } = source;
  const comparison = useComparison(source, "grid");
  const budget = Math.round(plan.annualSpending) || undefined;
  return (
    <details className="space-y-3 rounded-md border p-3">
      <summary className="cursor-pointer font-medium">
        Retirement flexibility · date and spending heatmap
      </summary>
      <p>
        How often would savings cover spending through{" "}
        {monthLabel(plan.endDate)}? Compare dates around{" "}
        {monthLabel(plan.retirementDate)} and budgets up to 20% above and below
        your choice. Spending changes at retirement. Mortgage and dated bills
        stay separate.
      </p>
      <form
        className="space-y-3"
        onChange={comparison.reset}
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          if (!ready) return;
          const settings = { ...readGrid(values), mix };
          void comparison.run({ input, settings });
        }}
      >
        <fieldset
          disabled={comparison.pending}
          className="grid grid-cols-2 gap-3 md:grid-cols-4"
          key={plan.annualSpending}
        >
          <Fields
            fields={[
              ["gridAnnual", "Spending in today’s pounds (£/yr)", budget],
              ["gridInterval", "Years between dates", 2, 1, 10],
              ["gridTrials", "Paths per cell", 100, 10, 1000],
              ["gridSeed", "Seed", 42, 0, 4294967295],
            ]}
          />
        </fieldset>

        <CompareButton
          disabled={!ready}
          label="Simulate retirement dates"
          comparison={comparison}
        />
      </form>
      {comparison.result && <FundingGrid grid={comparison.result} />}
      <p className="text-xs text-muted-foreground">
        Each cell uses the mix above and the same sampled UK years from
        retirement. No spending cuts. Percentages describe the simulated paths
        only. {riskModel}. See market replay for sources and limitations.
      </p>
    </details>
  );
}

function GridHeader({ grid: { columns } }: Readonly<{ grid: Grid }>) {
  return (
    <thead>
      <tr>
        <th scope="col" className="w-16 text-left">
          £/yr
        </th>
        {columns.map(({ retirementDate }) => (
          <th scope="col" key={retirementDate}>
            {monthLabel(retirementDate)}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function readGrid(values: FormData) {
  return {
    annual: Number(values.get("gridAnnual")),
    interval: Number(values.get("gridInterval")),
    trials: Number(values.get("gridTrials")),
    seed: Number(values.get("gridSeed")),
  };
}
