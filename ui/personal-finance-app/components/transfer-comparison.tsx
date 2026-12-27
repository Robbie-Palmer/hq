"use client";
import { Input } from "@hq/ui/input";
import { sumAmounts } from "finance-money";
import type { CatalogueEntry } from "personal-finance-contracts/fund-market";
import { useId, useState } from "react";
import { partialTransfer } from "../domain/pensionTransfer";

const fields = [
  ["amount", "Partial transfer (£)", "", 0.01, 1e10],
  ["years", "Years after transfer", "10", 1, 75],
  ["missedMove", "Market move while in cash (%)", "0", -99, 100],
  ["workplaceGrowth", "Workplace growth before fees (%/yr)", "5", -99, 100],
  ["sippGrowth", "SIPP growth before fees (%/yr)", "5", -99, 100],
  ["charges", "One-off costs from pot (£)", "0", 0, 1e10],
  ["currentFee", "Workplace total fee (%/yr)", "", 0, 99],
  ["fundFee", "SIPP fund fee (%/yr)", "", 0, 99],
  ["platform", "Extra SIPP platform fee (%/yr)", "0", 0, 99],
] as const;
const money = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  maximumFractionDigits: 2,
});

function outcome(difference: number) {
  if (difference === 0) return "Both options are level";
  return `SIPP ${money.format(Math.abs(difference))} ${difference > 0 ? "ahead" : "behind"}`;
}

function TransferResults({
  result,
  years,
  compareGrowth,
  compareMove,
}: Readonly<{
  result: NonNullable<ReturnType<typeof partialTransfer>>;
  years: number;
  compareGrowth: boolean;
  compareMove: boolean;
}>) {
  const horizon = `${years} ${years === 1 ? "year" : "years"}`;
  return (
    <div
      aria-live="polite"
      className="space-y-2 rounded-md bg-muted p-3 tabular-nums"
    >
      <strong className="text-base">
        {outcome(result.difference)} after {horizon}
      </strong>
      <p>
        Stay {money.format(result.kept)} · Transfer{" "}
        {money.format(result.transferred)}
      </p>
      <p>
        To match the workplace fund over {horizon}, the SIPP needs about{" "}
        <strong>
          {result.requiredSippGrowth.toFixed(2)}% annual growth before fees
        </strong>
        .
      </p>
      {compareGrowth && (
        <p>
          Equal growth before fees · {outcome(result.equalGrowthDifference)}
        </p>
      )}
      {compareMove && (
        <p>Flat market during transfer · {outcome(result.neutralDifference)}</p>
      )}
      {result.initialGap > 0 && (
        <p>
          SIPP starts {money.format(result.initialGap)} ahead at reinvestment.
        </p>
      )}
      {result.catchUp !== 0 && (
        <p>
          SIPP starts {money.format(Math.abs(result.initialGap))} behind ·{" "}
          {catchUpText(result.catchUp)}
        </p>
      )}
    </div>
  );
}

function catchUpText(months: number | null) {
  if (months === null) return "No catch-up at these returns and fees";
  return `Break-even after ${months} ${months === 1 ? "month" : "months"}`;
}

function useTransferComparison(fund: CatalogueEntry) {
  const prefix = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const key = (id: string) =>
    id === "fundFee" || id === "sippGrowth" ? `${fund.isin}:${id}` : id;
  const value = (id: string, initial: string) =>
    values[key(id)] ??
    (id === "fundFee" && fund.costBps !== null
      ? String(fund.costBps / 100)
      : initial);
  const number = (id: string) => {
    const text = value(id, fields.find(([name]) => name === id)?.[2] ?? "");
    return text === "" ? Number.NaN : Number(text);
  };
  const change = (id: string, next: string) => {
    setValues((current) => ({ ...current, [key(id)]: next }));
  };
  const result = fields.every(
    ([id, , , min, max]) => number(id) >= min && number(id) <= max,
  )
    ? partialTransfer({
        amount: number("amount"),
        currentFee: number("currentFee"),
        destinationFee: sumAmounts(number("platform"), number("fundFee")),
        charges: number("charges"),
        missedMove: number("missedMove"),
        workplaceGrowth: number("workplaceGrowth"),
        sippGrowth: number("sippGrowth"),
        years: number("years"),
      })
    : null;
  return { change, number, prefix, result, value };
}

type TransferModel = ReturnType<typeof useTransferComparison>;

function TransferFields({ model }: Readonly<{ model: TransferModel }>) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {fields.map(([id, label, initial, min, max]) => (
        <label
          htmlFor={model.prefix + id}
          key={id}
          className="grid content-between gap-1"
        >
          {label}
          <Input
            id={model.prefix + id}
            type="number"
            min={min}
            max={max}
            step={id === "years" ? 1 : "any"}
            value={model.value(id, initial)}
            onChange={(event) => model.change(id, event.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

export function TransferComparison({
  fund,
}: Readonly<{ fund: CatalogueEntry }>) {
  const model = useTransferComparison(fund);
  return (
    <details className="space-y-3 rounded-md border p-3 text-xs">
      <summary className="cursor-pointer font-semibold">
        Compare a partial transfer to a SIPP
      </summary>
      <p>
        Destination · {fund.name}. New contributions stay in the workplace
        scheme. Compare the amount moved only.
      </p>
      <TransferFields model={model} />
      <p>
        Use the extra platform cost on this amount after any caps. A positive
        market move means missing a gain while out of the market. Use zero for
        continuous exposure.
      </p>
      {model.result ? (
        <TransferResults
          result={model.result}
          years={model.number("years")}
          compareGrowth={
            model.number("workplaceGrowth") !== model.number("sippGrowth")
          }
          compareMove={model.number("missedMove") !== 0}
        />
      ) : (
        <p>
          Enter the amount and fees. One-off costs must be less than the
          transfer.
        </p>
      )}
      <p>
        Growth rates are illustrative and apply from reinvestment. This
        comparison resets on reload.
      </p>
    </details>
  );
}
