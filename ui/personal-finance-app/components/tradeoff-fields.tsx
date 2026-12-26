import { Input } from "@hq/ui/input";
import { format, parseISO } from "date-fns";
import { useId, useState } from "react";
import type { RetirementStopSearchInput } from "../domain/retirementProjectionRange";
import { formatCurrency, formatCurrencyAxisTick } from "../lib";
import type { AssetTrackerContextValue } from "./asset-tracker-provider";

export type TradeoffProps = Readonly<{
  plan: RetirementStopSearchInput;
  pay: AssetTrackerContextValue["employmentPayReferences"][number] | undefined;
}>;

export const gbp = (value: number) => formatCurrency(value, "GBP");
export const compact = (value: number) => formatCurrencyAxisTick(value, "GBP");
export const monthLabel = (value: string | null) =>
  value ? format(parseISO(value), "MMM yyyy") : "Beyond plan";
export const selection =
  "h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm";
export const fieldGrid = "grid grid-cols-2 items-end gap-3 lg:grid-cols-3";

export function SummaryFigures({
  items,
}: Readonly<{ items: [string, string][] }>) {
  return (
    <dl className="grid grid-cols-2 gap-3 tabular-nums md:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Amount({
  label,
  value,
  onChange,
  min = 0,
  max = 10_000_000,
  step = "any",
}: Readonly<{
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number | "any";
}>) {
  const id = useId();
  // A number input reports an empty value while the user types a leading minus.
  const [editingEmpty, setEditingEmpty] = useState(false);
  return (
    <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
      {label}
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={editingEmpty && value === 0 ? "" : value}
        placeholder="0"
        onBlur={() => setEditingEmpty(false)}
        onChange={(event) => {
          setEditingEmpty(min < 0 && event.target.value === "");
          onChange(Math.max(min, Number(event.target.value)));
        }}
      />
    </label>
  );
}
