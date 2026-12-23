import { Decimal, settle } from "finance-money";
import type { HouseholdMonth } from "finance-portfolio";

/**
 * A separate reserve is drawn last and keeps pace with inflation at each
 * statement. Deposits start on the first statement after the valuation.
 */
export function reserveForShortfalls(
  rows: readonly Pick<HouseholdMonth, "shortfall" | "ledger">[],
  annualInflation: number,
) {
  let total = new Decimal(0);
  let monthly: Decimal | null = new Decimal(0);

  function cover(amount: number, deposits: number) {
    if (amount <= 0) return;
    const price = (1 + annualInflation) ** (deposits / 12);
    total = total.plus(new Decimal(amount).div(price));
    // Each deadline needs all the cash spent so far. Later deposits cannot
    // repair an earlier deficit, even within a single statement period.
    if (deposits === 0) monthly = null;
    else if (monthly) monthly = Decimal.max(monthly, total.div(deposits));
  }

  rows.forEach(({ ledger, shortfall }, index) => {
    const early = settle(ledger.earlyShortfall ?? 0);
    const onStatement = new Decimal(settle(shortfall)).minus(early);
    cover(early, Math.max(0, index - 1));
    cover(onStatement.toNumber(), index);
  });
  return {
    cash: total.toDecimalPlaces(2, Decimal.ROUND_CEIL).toNumber(),
    monthly: monthly?.toDecimalPlaces(2, Decimal.ROUND_CEIL).toNumber() ?? null,
  };
}
