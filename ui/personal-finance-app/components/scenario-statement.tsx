"use client";

import { Button } from "@hq/ui/button";
import type { HouseholdMonth } from "finance-portfolio";
import { useState } from "react";
import type { scenarioProjection } from "../domain/scenarioComparison";
import { formatAccountCurrency } from "../lib";
import { PlanningTimeSlider } from "./planning-time-slider";
import { monthLabel } from "./tradeoff-fields";

type Projection = ReturnType<typeof scenarioProjection>;
const pounds = (n: number) => formatAccountCurrency(n, "GBP");

function AccountMovements({
  projection,
  index,
  row,
}: Readonly<{ projection: Projection; index: number; row: HouseholdMonth }>) {
  const before = projection.rows[index - 1]?.balances;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right tabular-nums text-xs">
        <caption className="text-left font-medium">
          Balances on {row.date}
        </caption>
        <thead>
          <tr>
            {[
              "Account",
              "Opening",
              "Deposits",
              "Growth",
              "Transfers",
              "Principal repaid",
              "Withdrawals",
              "Closing",
            ].map((label) => (
              <th key={label} className="p-2 first:text-left" scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {projection.plan.accounts.map(({ id, name, balance }) => (
            <tr key={id} className="border-t">
              <th scope="row" className="p-2 text-left">
                {name}
              </th>
              <td>{pounds(before?.[id] ?? balance)}</td>
              <td>{pounds(row.deposits[id] ?? 0)}</td>
              <td>{pounds(row.returns[id] ?? 0)}</td>
              <td>{pounds(row.transfers[id] ?? 0)}</td>
              <td>{pounds(row.principal[id] ?? 0)}</td>
              <td>{pounds(row.withdrawals[id] ?? 0)}</td>
              <td>{pounds(row.balances[id] ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Payments({
  row,
  plan,
}: Readonly<{ row: HouseholdMonth; plan: Projection["plan"] }>) {
  const items = [
    ["Statement income", row.ledger.netIncome + row.earnings],
    ["Regular spending", row.spending],
    ["Tax on assets and withdrawals", row.tax],
    ["Fees", row.fees],
    ["Unfunded spending", row.shortfall],
    ["Borrowing outstanding", row.shortfallDebt ?? 0],
  ] as const;
  return (
    <>
      <dl className="grid gap-2 sm:grid-cols-3">
        {items.map(([name, value]) => (
          <div key={name}>
            <dt className="text-xs text-muted-foreground">{name}</dt>
            <dd className="font-medium tabular-nums">{pounds(value)}</dd>
          </div>
        ))}
      </dl>
      {!!row.ledger.earlyShortfall && (
        <p>
          {pounds(row.ledger.earlyShortfall)} of the gap arose before statement
          income arrived.
        </p>
      )}
      {row.ledger.movements.length > 0 && (
        <ol aria-label="Dated movements" className="divide-y">
          {row.ledger.movements.map(({ label, date, amount, kind }, i) => (
            <li
              className="flex flex-wrap justify-between gap-2 py-1 text-xs"
              key={`${date}-${label}-${i}`}
            >
              <time dateTime={date}>{date}</time>
              <span className="flex-1 break-words">
                {kind === "rental"
                  ? (plan.accounts.find((a) => a.id === label)?.name ?? label)
                  : label}
              </span>
              <span>
                {kind === "transfer" ? "Transfer " : ""}
                {pounds(amount)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function ScenarioStatement({
  projection,
}: Readonly<{ projection: Projection }>) {
  const { rows, plan } = projection;
  const [selection, setSelection] = useState<string>();
  const stop = rows.findIndex(
    (r) => r.date.slice(0, 7) >= plan.retirementDate.slice(0, 7),
  );
  const firstGap = rows.findIndex((r) => r.shortfall >= 0.005);
  const chosen = rows.findIndex((r) => r.date === selection);
  const index = chosen < 0 ? Math.max(0, stop) : chosen;
  const row = rows[index];
  if (!row) return null;
  const choose = (i: number) => setSelection(rows[i]?.date);
  return (
    <details className="min-w-0 space-y-3">
      <summary className="cursor-pointer">Inspect monthly funding</summary>
      <div className="flex flex-wrap gap-2">
        {stop >= 0 && (
          <Button variant="outline" size="sm" onClick={() => choose(stop)}>
            All work stops
          </Button>
        )}
        {firstGap >= 0 && (
          <Button variant="outline" size="sm" onClick={() => choose(firstGap)}>
            First gap
          </Button>
        )}
      </div>
      <PlanningTimeSlider
        label="Inspect household month"
        display={monthLabel(row.date)}
        value={index}
        maximum={rows.length - 1}
        onChange={choose}
      />
      {row.openingSnapshot ? (
        <p>Opening balances</p>
      ) : (
        <Payments row={row} plan={plan} />
      )}
      <AccountMovements projection={projection} index={index} row={row} />
      <p className="text-xs text-muted-foreground">
        Withdrawals are shown as positive amounts. Subtract them from the other
        columns to get the closing balance.
      </p>
    </details>
  );
}
