"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { Money } from "finance-money";
import {
  type FundMarket,
  FundMarketSchema,
  globalAllCap,
} from "personal-finance-contracts/fund-market";
import { useEffect, useId, useState } from "react";
import { useDemoSession } from "./demo-session";

export function useFundMarket(
  enabled: boolean,
  isin: FundMarket["isin"] = globalAllCap.isin,
) {
  const demo = useDemoSession();
  const [data, setData] = useState<FundMarket | null>();
  useEffect(() => {
    if (!enabled || demo !== null) return;
    const request = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/finance/v1/funds/${isin}`, {
          signal: request.signal,
          credentials: "same-origin",
        });
        if (!response.ok) throw new Error();
        const result = FundMarketSchema.parse(await response.json());

        if (!request.signal.aborted) setData(result);
      } catch {
        if (!request.signal.aborted) setData(null);
      }
    }
    void load();
    return () => request.abort();
  }, [enabled, isin, demo]);
  if (demo) return null;
  if (demo === undefined || !enabled || (data && data.isin !== isin))
    return undefined;
  return data;
}

type Feed = FundMarket | null | undefined;
function refreshStatus(state: FundMarket["priceStatus"]) {
  if (state === "unavailable") return " · Last refresh failed";
  if (state === "refreshing") return " · Refreshing…";
  return "";
}

export function FundHoldingsSummary({ data }: { data: Feed }) {
  if (data === undefined) return <p role="status">Checking fund holdings…</p>;
  if (!data?.holdingsDate)
    return (
      <p className="text-xs text-muted-foreground">
        {data?.holdingsStatus === "refreshing"
          ? "Checking for updated holdings…"
          : data?.holdingsStatus === "unconfigured"
            ? "Automatic holdings updates are off."
            : "Holdings are unavailable."}{" "}
        Import one holdings spreadsheet for this fund to see its companies,
        countries and sectors across all linked accounts. The chart uses your
        recorded balances.
      </p>
    );
  const coverage = data.weights
    .filter((w) => w.dimension === "holding")
    .reduce((sum, w) => sum + w.weight, 0);
  return (
    <p className="text-xs text-muted-foreground">
      FundFacts · Holdings as of {data.holdingsDate} ·{" "}
      {(coverage * 100).toFixed(1)}% by weight disclosed
      {refreshStatus(data.holdingsStatus)}
    </p>
  );
}

function PriceSummary({ data }: { data: Feed }) {
  if (data === undefined) return <p role="status">Checking unit price…</p>;
  const quote = data?.prices.at(-1);
  return (
    <p className="text-xs text-muted-foreground">
      {quote && data ? (
        <>
          EODHD ·{" "}
          <strong className="text-foreground">
            £{quote.price} per unit on {quote.date}
          </strong>
          {refreshStatus(data.priceStatus)}
        </>
      ) : (
        "Enter the unit price and units from the same statement to estimate the balance."
      )}
    </p>
  );
}

type UnitQuote = NonNullable<FundMarket["prices"]>[number];

function PriceDateSelect({
  prices,
  date,
  choose,
}: {
  prices: UnitQuote[];
  date: string;
  choose: (date: string) => void;
}) {
  if (!prices.length) return null;
  return (
    <label className="grid gap-1">
      Price date
      <select
        className="h-9 rounded-md border bg-background px-2"
        value={date}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="">Latest</option>
        {prices.toReversed().map((price) => (
          <option key={price.date} value={price.date}>
            {price.date} · £{price.price}
          </option>
        ))}
      </select>
    </label>
  );
}

function UnitInputs({
  priceId,
  unitsId,
  manual,
  units,
  quote,
  setManual,
  setUnits,
}: {
  priceId: string;
  unitsId: string;
  manual: string;
  units: string;
  quote?: UnitQuote;
  setManual: (value: string) => void;
  setUnits: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={priceId} className="grid gap-1">
        Unit price (£)
        <Input
          id={priceId}
          className="w-32"
          type="number"
          step="any"
          value={manual}
          placeholder={quote ? String(quote.price) : "Enter price"}
          onChange={(event) => setManual(event.target.value)}
        />
      </label>
      <label htmlFor={unitsId} className="grid gap-1">
        Units held
        <Input
          id={unitsId}
          className="w-32"
          type="number"
          step="any"
          value={units}
          onChange={(event) => setUnits(event.target.value)}
        />
      </label>
    </>
  );
}

function ValuationResult({
  total,
  existing,
  apply,
}: {
  total: Money["amount"] | null;
  existing: boolean;
  apply: (amount: string) => void;
}) {
  if (!total) return null;
  return (
    <>
      <output className="py-2 font-semibold tabular-nums">
        £{total.toFixed(2)}
      </output>
      {existing && total.gt(0) && total.lte(100_000_000) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => apply(total.toFixed(2))}
        >
          Use in comparison
        </Button>
      )}
    </>
  );
}

export function UnitValuation({
  apply,
  existing,
}: {
  existing: boolean;
  apply: (amount: string) => void;
}) {
  const priceId = useId();
  const unitsId = useId();
  const data = useFundMarket(true);
  const [date, setDate] = useState("");
  const [units, setUnits] = useState("");
  const [manual, setManual] = useState("");
  const prices = data?.prices ?? [];
  const quote = date ? prices.find((q) => q.date === date) : prices.at(-1);
  const price = Number(manual || quote?.price);
  const total =
    price > 0 &&
    price <= 1_000_000 &&
    Number(units) > 0 &&
    Number(units) <= 100_000_000
      ? new Money("GBP", price).times(Number(units)).settled().amount
      : null;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <PriceSummary data={data} />
      <div className="flex flex-wrap items-end gap-2 text-xs">
        <PriceDateSelect
          prices={prices}
          date={date}
          choose={(value) => {
            setDate(value);
            setManual("");
          }}
        />
        <UnitInputs
          priceId={priceId}
          unitsId={unitsId}
          manual={manual}
          units={units}
          quote={quote}
          setManual={setManual}
          setUnits={setUnits}
        />
        <ValuationResult total={total} existing={existing} apply={apply} />
      </div>
      <p className="text-xs text-muted-foreground">
        This estimate leaves recorded balances and pooled cost unchanged.
      </p>
    </div>
  );
}
