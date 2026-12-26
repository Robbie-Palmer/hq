"use client";

import { ukTaxYearForDate } from "finance-tax-rules/rental";
import { useState } from "react";
import { type PropertyPeriod, propertyTaxes } from "../domain/propertyForecast";
import { formatAccountCurrency, todayIsoDate } from "../lib";
import { monthLabel, selection } from "./tradeoff-fields";

const money = (amount: number) => formatAccountCurrency(amount, "GBP");

function TransactionTax({ period }: Readonly<{ period: PropertyPeriod }>) {
  if (period.purchase)
    return (
      <p className="text-sm">
        <strong>
          {period.name} · {monthLabel(period.date)}
        </strong>{" "}
        ·{" "}
        {period.purchase.manualTax
          ? "Move tax entered in the plan"
          : "Purchase duty"}{" "}
        {money(period.purchase.tax)}
      </p>
    );
  const sale = period.sale;
  if (!sale) return null;
  return (
    <div className="text-sm">
      <strong>
        {period.name} · {monthLabel(period.date)}
      </strong>
      <p>
        {sale.manualTax
          ? `Move tax entered in the plan ${money(sale.tax)}`
          : `Capital Gains Tax ${money(sale.tax)}`}
        {period.rental?.relief
          ? ` · Private Residence Relief ${(period.rental.relief * 100).toFixed(1)}%`
          : ""}
      </p>
      {sale.negativeEquity > 0 && (
        <p>
          Negative equity {money(sale.negativeEquity)} ·{" "}
          {money(sale.cashRequired)} needed at completion
        </p>
      )}
    </div>
  );
}

function OwnerTax({
  owner,
  name,
}: Readonly<{
  owner: ReturnType<typeof propertyTaxes>[number];
  name?: string;
}>) {
  return (
    <div className="space-y-1 border-t pt-3">
      <h3 className="font-medium">{name ?? owner.id}</h3>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
        {Object.entries({
          Rent: owner.rent,
          "Operating profit": owner.profit,
          "Income Tax": owner.incomeTax,
          "Gain after relief": owner.gain,
          "Capital Gains Tax": owner.cgt,
        }).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{money(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function PropertyTaxHeader({
  years,
  year,
  total,
  hasOwners,
  setSelected,
}: Readonly<{
  years: string[];
  year: string;
  total: number;
  hasOwners: boolean;
  setSelected: (year: string) => void;
}>) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <label className="grid gap-1 text-xs font-medium">
        <span>Property tax year</span>
        <select
          className={selection}
          value={year}
          onChange={(event) => setSelected(event.target.value)}
        >
          {years.map((candidate) => (
            <option key={candidate}>{candidate}</option>
          ))}
        </select>
      </label>
      {hasOwners && (
        <strong className="tabular-nums">
          {money(total)} rental income tax and CGT
        </strong>
      )}
    </div>
  );
}

type PropertyTaxProps = Readonly<{
  periods: PropertyPeriod[];
  members: readonly { id: string; displayName: string }[];
  memberIds?: readonly string[];
}>;

function PropertyTaxResult({
  periods,
  members,
  memberIds,
  years,
  year,
  setSelected,
}: PropertyTaxProps &
  Readonly<{
    years: string[];
    year: string;
    setSelected: (year: string) => void;
  }>) {
  const owners = propertyTaxes(periods, year, memberIds);
  const transactions = periods.filter(
    (period) => (period.sale || period.purchase) && period.year === year,
  );
  const total = owners.reduce(
    (sum, owner) => sum + owner.incomeTax + owner.cgt,
    0,
  );
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <PropertyTaxHeader
        years={years}
        year={year}
        total={total}
        hasOwners={owners.length > 0}
        setSelected={setSelected}
      />
      {owners.map((owner) => (
        <OwnerTax
          key={owner.id}
          owner={owner}
          name={members.find((member) => member.id === owner.id)?.displayName}
        />
      ))}
      {!memberIds &&
        transactions.map((period) => (
          <TransactionTax key={period.id + period.date} period={period} />
        ))}
      {!owners.length && (memberIds || !transactions.length) && (
        <p>No rental or sale tax allocated to this view.</p>
      )}
      <p className="text-xs text-muted-foreground">
        Forecast months only, in today’s money. The planner estimates property
        taxes separately from the tax summary and export. Purchase duty and any
        move tax entered in the plan are separate from owner totals.
      </p>
    </div>
  );
}

export function PropertyTax(props: PropertyTaxProps) {
  const [selected, setSelected] = useState("");
  const years = [...new Set(props.periods.map((period) => period.year))].sort(
    (left, right) => left.localeCompare(right),
  );
  const current = ukTaxYearForDate(todayIsoDate());
  const year = years.includes(selected)
    ? selected
    : (props.periods.find((period) => period.sale)?.year ??
      years.find((candidate) => candidate >= current) ??
      years.at(-1) ??
      "");
  return (
    <PropertyTaxResult
      {...props}
      years={years}
      year={year}
      setSelected={setSelected}
    />
  );
}
