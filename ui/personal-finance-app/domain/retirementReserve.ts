import { Decimal } from "finance-money";
import type { HouseholdMonth } from "finance-portfolio";

function roundReserve(amount: Decimal) {
  // The ledger supplies numbers. Remove division noise such as
  // 12 × 100.00166666666667 = 1200.02000000000004 before rounding up.
  return amount
    .toDecimalPlaces(9)
    .toDecimalPlaces(2, Decimal.ROUND_CEIL)
    .toNumber();
}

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

  function cover(amount: Decimal, deposits: number) {
    if (amount.lte(0)) return;
    const price = (1 + annualInflation) ** (deposits / 12);
    total = total.plus(amount.div(price));
    // Each deadline needs all the cash spent so far. Later deposits cannot
    // repair an earlier deficit, even within a single statement period.
    if (deposits === 0) monthly = null;
    else if (monthly) monthly = Decimal.max(monthly, total.div(deposits));
  }

  rows.forEach(({ ledger, shortfall }, index) => {
    const early = new Decimal(ledger.earlyShortfall ?? 0);
    cover(early, Math.max(0, index - 1));
    cover(new Decimal(shortfall).minus(early), index);
  });
  return {
    cash: roundReserve(total),
    monthly: monthly === null ? null : roundReserve(monthly),
  };
}
