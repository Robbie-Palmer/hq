import type { HouseholdMonth, HouseholdPlan } from "finance-portfolio";
import type { Currency } from "../domain/currency";
import { formatAccountCurrency } from "../lib";
import { monthLabel } from "./tradeoff-fields";

export function SaleFunding({
  plan,
  rows,
  currency,
}: Readonly<{
  plan: HouseholdPlan;
  rows: HouseholdMonth[];
  currency: Currency;
}>) {
  const money = (value: number) => formatAccountCurrency(value, currency);
  const rate = plan.shortfallBorrowingRate;
  return rows.flatMap((row) =>
    (row.saleFunding ?? []).map((sale) => {
      const name = plan.accounts.find(
        (account) => account.id === sale.propertyId,
      )?.name;
      return (
        <section
          key={`${sale.propertyId}${row.date}`}
          className="rounded-lg border bg-muted/40 p-3 text-sm tabular-nums"
        >
          <div className="flex flex-wrap justify-between gap-2">
            <span>
              {name} · {monthLabel(row.date)}
            </span>
            <strong>{money(sale.cashRequired)} needed at completion</strong>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Sale {money(sale.price)} · Mortgage {money(sale.loan)}
            {sale.negativeEquity > 0 && (
              <> · Negative equity {money(sale.negativeEquity)}</>
            )}
            {sale.replacement > 0 && (
              <> · Replacement {money(sale.replacement)}</>
            )}{" "}
            · Fees {money(sale.fees)} · Tax {money(sale.tax)}
          </p>
          <p className="mt-2">
            Covered by income and accessible assets{" "}
            {money(sale.cashRequired - sale.gap)}
          </p>
          {sale.gap >= 0.005 && (
            <p className="font-medium text-destructive">
              {money(sale.gap)} still needed.{" "}
              {rate == null
                ? "This amount remains an unpaid liability."
                : `The forecast assumes borrowing at ${Number((rate * 100).toFixed(2))}% a year. Financing is unconfirmed.`}
            </p>
          )}
        </section>
      );
    }),
  );
}
