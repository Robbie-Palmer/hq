"use client";

import { useState } from "react";
import type { PropertyPeriod } from "../domain/propertyForecast";
import { formatAccountCurrency, todayIsoDate } from "../lib";
import {
  completionFlows,
  lettingFlows,
  purchaseFlows,
} from "../lib/propertySankey";
import { FlowSankeyChart } from "./flow-sankey-chart";
import { monthLabel, selection } from "./tradeoff-fields";

const money = (amount: number) => formatAccountCurrency(amount, "GBP");

function Sale({
  sale,
}: Readonly<{ sale: NonNullable<PropertyPeriod["sale"]> }>) {
  const outcome = sale.cashRequired
    ? `${money(sale.cashRequired)} needed at completion`
    : `${money(sale.releasedCapital)} released`;
  return (
    <FlowSankeyChart
      currency="GBP"
      title={outcome}
      data={completionFlows(sale)}
      oneOff
      description={[
        sale.negativeEquity > 0
          ? `Negative equity of ${money(sale.negativeEquity)} before fees and tax.`
          : "",
        "One-off amounts in today’s money.",
        sale.gap >= 0.005 ? "The plan assumes borrowing to cover the gap." : "",
      ].join(" ")}
    />
  );
}

function Rent({ months }: Readonly<{ months: PropertyPeriod[] }>) {
  const [selected, setSelected] = useState<number>();
  const current = months.findIndex(
    (month) => month.date.slice(0, 7) >= todayIsoDate().slice(0, 7),
  );
  const index = selected ?? Math.max(0, current);
  const entry = months[index];
  const rental = entry?.rental;
  if (!entry || !rental) return null;
  const data = lettingFlows(rental);
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-3 text-sm">
        <span>{monthLabel(entry.date)}</span>
        <input
          type="range"
          aria-label="Rental month"
          aria-valuetext={monthLabel(entry.date)}
          className="min-w-0 flex-1"
          value={index}
          min={0}
          max={months.length - 1}
          onChange={(event) => setSelected(event.target.valueAsNumber)}
        />
      </label>
      {data.links.length ? (
        <FlowSankeyChart
          currency="GBP"
          title={`${money(Math.abs(rental.netRent))}${
            rental.netRent < 0 ? " cash needed" : " rental surplus"
          }`}
          data={data}
          description="Monthly rent after vacancy, expenses, mortgage payments and a tax reserve, in today’s money. Sales are shown separately."
        />
      ) : (
        <p>No rental cash flow this month.</p>
      )}
    </div>
  );
}

function flowChoices(periods: PropertyPeriod[]) {
  const rentals = new Map<string, PropertyPeriod[]>();
  for (const period of periods) {
    if (
      !period.rental ||
      period.rental.purchase ||
      (period.rental.use && period.rental.use !== "rental")
    )
      continue;
    const months = rentals.get(period.id) ?? [];
    months.push(period);
    rentals.set(period.id, months);
  }
  return [
    ...periods.flatMap((period) =>
      period.sale
        ? [
            {
              id: `sale-${period.id}${period.date}`,
              label: `${period.name} · Sale ${monthLabel(period.date)}`,
              view: <Sale sale={period.sale} />,
            },
          ]
        : [],
    ),
    ...periods.flatMap((period) =>
      period.purchase
        ? [
            {
              id: `purchase-${period.id}${period.date}`,
              label: `${period.name} · Purchase ${monthLabel(period.date)}`,
              view: (
                <FlowSankeyChart
                  currency="GBP"
                  title={`${money(period.purchase.cash)} needed to buy`}
                  description="One-off amounts in today’s money."
                  data={purchaseFlows(period.purchase)}
                  oneOff
                />
              ),
            },
          ]
        : [],
    ),
    ...Array.from(rentals, ([key, months]) => ({
      id: `rent-${key}`,
      label: `${months[0]?.name} · Monthly rent`,
      view: <Rent months={months} />,
    })),
  ];
}

export function PropertyFlows({
  periods,
}: Readonly<{ periods: PropertyPeriod[] }>) {
  const [id, setId] = useState("");
  const choices = flowChoices(periods);
  const active = choices.find((choice) => choice.id === id) ?? choices[0];
  if (!active)
    return <p>No rental receipts, purchase or sale in this period.</p>;
  return (
    <div className="space-y-3">
      <label className="grid max-w-sm gap-1 text-xs font-medium">
        <span>Property cash flow</span>
        <select
          className={selection}
          value={active.id}
          onChange={(event) => setId(event.target.value)}
        >
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <div key={active.id}>{active.view}</div>
    </div>
  );
}
