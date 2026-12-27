import { format, parseISO } from "date-fns";
import type { Currency } from "../domain/currency";
import { targetAtStop } from "../domain/retirementTarget";
import { formatAccountCurrency } from "../lib";

const rate = new Intl.NumberFormat("en-GB", {
  style: "percent",
  maximumSignificantDigits: 6,
});

export function RetirementTarget({
  comparison,
  withdrawalRate,
  currency,
}: Readonly<{
  comparison: Parameters<typeof targetAtStop>[0];
  withdrawalRate: number;
  currency: Currency;
}>) {
  const result = targetAtStop(comparison, withdrawalRate);
  if (!result) return null;
  const { date, annual, capital, target, mortgage } = result;
  const money = (amount: number) => formatAccountCurrency(amount, currency);
  return (
    <section
      aria-label="Financial independence at retirement"
      className="space-y-2 rounded-lg border p-4 text-sm"
    >
      <h3 className="text-base font-semibold">
        Financial independence at retirement
      </h3>
      <p>
        <strong>{capital >= target ? "Target reached" : "Below target"}</strong>
        {" · "}
        {money(capital)} of {money(target)} in today’s money
      </p>
      <p>
        {comparison.centralForecast.assumption.name} estimate using balances on{" "}
        {format(parseISO(date), "d MMM yyyy")}. The target uses {money(annual)}{" "}
        a year in living costs at a {rate.format(withdrawalRate)} withdrawal
        rate
        {mortgage > 0 && (
          <> plus {money(mortgage)} in remaining mortgage payments</>
        )}
        .
      </p>
      <p className="text-xs text-muted-foreground">
        Financial wealth includes locked pensions and excludes property. The
        target ignores future income. Check lifetime balances below to see
        whether withdrawals can cover bills after tax and fees.
      </p>
    </section>
  );
}
