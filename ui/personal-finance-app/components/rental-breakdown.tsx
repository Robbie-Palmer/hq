"use client";
import type { RentalMonth } from "finance-portfolio";
import { useState } from "react";
import { gbp, monthLabel, SummaryFigures } from "./tradeoff-fields";

const panel = "rounded-lg border p-3 space-y-3";

function initialMonth(months: RentalMonth[]): number {
  if (months[0]?.property)
    return Math.max(
      0,
      months.findIndex((month) => month.use === "rental" || month.sale),
    );
  if (months[0]?.purchase) return 1;
  return 0;
}

export function RentalBreakdown({
  months,
}: Readonly<{ months: RentalMonth[] }>) {
  const [index, setIndex] = useState(() => initialMonth(months));
  const position = Math.min(index, months.length - 1);
  const m = months[position];
  if (!m) return null;
  return (
    <section className={panel}>
      <div className="flex items-center justify-between gap-2">
        <h5 className="font-medium">
          Monthly cash flow · {monthLabel(m.date)}
        </h5>
        <strong>{gbp(m.cashFlow)}</strong>
      </div>
      <input
        type="range"
        className="w-full"
        min={0}
        max={months.length - 1}
        aria-label="Rental month"
        aria-valuetext={monthLabel(m.date)}
        value={position}
        onChange={(e) => setIndex(Number(e.target.value))}
      />
      <SummaryFigures
        items={[
          ["Rent collected", gbp(m.rent)],
          ["Management", gbp(-m.management)],
          ["Repairs", gbp(-m.repairs)],
          ["Insurance", gbp(-m.insurance)],
          ["Interest", gbp(-m.interest)],
          ["Principal", gbp(-m.principal)],
          ["Income tax reserve", gbp(-m.incomeTax)],
          ["After tax and loan", gbp(m.netRent)],
          ["Value before sale", gbp(m.value)],
          ["Loan before sale", gbp(m.loan)],
          ["Closing equity", gbp(m.equity)],
          ["Refinance fee", gbp(-m.resetFee)],
        ]}
      />
      {m.purchase && (
        <p>
          Upfront cash {gbp(m.openingCost)} including {gbp(m.duty)} purchase
          tax. Letting begins next month.
        </p>
      )}
      {m.sale && (
        <p>
          {m.proceeds < 0 ? "Sale needs" : "Sale releases"}{" "}
          {gbp(Math.abs(m.proceeds))} after settling the loan, {gbp(m.saleFees)}{" "}
          fees and {gbp(m.cgt)} capital gains tax.
          {m.relief != null &&
            ` Private Residence Relief covers ${(100 * m.relief).toFixed(1)}% of the gain.`}
        </p>
      )}
    </section>
  );
}
