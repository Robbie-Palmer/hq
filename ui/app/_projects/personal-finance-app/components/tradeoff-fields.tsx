import { format, parseISO } from "date-fns";
import { useId } from "react";
import { Input } from "@/components/ui/input";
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

export function Amount({
  label,
  value,
  onChange,
  max = 10_000_000,
  step = "any",
}: Readonly<{
  label: string;
  value: number;
  onChange: (value: number) => void;
  max?: number;
  step?: number | "any";
}>) {
  const id = useId();
  return (
    <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
      {label}
      <Input
        id={id}
        type="number"
        min={0}
        max={max}
        step={step}
        value={value}
        placeholder="0"
        onChange={(event) => onChange(Math.max(0, Number(event.target.value)))}
      />
    </label>
  );
}
