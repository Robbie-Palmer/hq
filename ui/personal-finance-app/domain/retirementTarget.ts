import { addMonths, differenceInCalendarMonths, parseISO } from "date-fns";
import { Decimal, settle, sumAmounts } from "finance-money";
import { financialCapital } from "finance-portfolio";
import type { RetirementProjectionRangeComparison } from "./retirementProjectionRange";

type Central = RetirementProjectionRangeComparison["centralForecast"];
type Statement = Central["forecast"]["points"][number];

export function lastStatementBeforeStop(
  rows: readonly { date: string; openingSnapshot?: boolean }[],
  stop: string,
) {
  // A closing statement on the stop date already includes that month's bills.
  return rows.findLastIndex(
    (row) => row.date < stop || (row.openingSnapshot && row.date === stop),
  );
}

function remainingSchedule({ scenario }: Central, from: string) {
  const loans = scenario.accounts.filter((a) => a.assetType === "mortgage");
  const single = loans.length === 1 ? loans[0]?.id : undefined;
  const ids = new Set(loans.map((loan) => loan.id));
  return (scenario.mortgagePayments ?? []).flatMap((payment) => {
    const id = payment.accountId ?? single;
    // A payment on the valuation day is posted after the opening snapshot.
    if (
      !id ||
      !ids.has(id) ||
      payment.date < from ||
      (payment.date === from && from !== scenario.startDate)
    )
      return [];
    return [{ ...payment, id }];
  });
}

function laterPayments(
  central: Central,
  schedule: ReturnType<typeof remainingSchedule>,
  last: Statement,
) {
  const { startDate } = central.scenario;
  const start = parseISO(startDate);
  const balances = { ...last.statement.balances };
  let total = new Decimal(0);
  const later = schedule
    .filter((p) => p.date > last.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const payment of later) {
    const debt = -(balances[payment.id] ?? 0);
    // Match the ledger's tolerance for fractional principal left at payoff.
    if (debt < 1e-7) continue;
    // A partial settlement can leave less principal than the original schedule.
    const principal = Math.min(debt, payment.principal);
    balances[payment.id] = sumAmounts(principal, -debt);
    const due = sumAmounts(
      Math.max(0, sumAmounts(principal, payment.interest)),
      payment.fees,
    );
    // Use the last statement available on the due date, even after a short February.
    const date = parseISO(payment.date);
    const offset = differenceInCalendarMonths(date, start);
    const month = addMonths(start, offset) > date ? offset - 1 : offset;
    total = total.plus(
      new Decimal(due).div(
        (1 + central.assumption.annualInflation) ** (month / 12),
      ),
    );
  }
  return total;
}

function remainingMortgage(
  central: Central,
  schedule: ReturnType<typeof remainingSchedule>,
  index: number,
  last: Statement,
) {
  if (!schedule.length) return new Decimal(0);
  let total = laterPayments(central, schedule, last);
  // The actual charges reflect early repayment and sales, unlike the original schedule.
  central.forecast.points.forEach((row, i) => {
    if (i <= index) return;
    for (const movement of row.statement.movements) {
      if (movement.kind !== "instalment") continue;
      const month = movement.date < row.date ? i - 1 : i;
      const price = (1 + central.assumption.annualInflation) ** (month / 12);
      total = total.minus(new Decimal(movement.amount).div(price));
    }
  });
  return total;
}

/** A wealth benchmark in today's money, independent of the cash-access test. */
export function targetAtStop(
  {
    centralForecast,
    workChangeDate,
  }: Pick<
    RetirementProjectionRangeComparison,
    "centralForecast" | "workChangeDate"
  >,
  withdrawalRate: number,
) {
  const { forecast, scenario, assumption } = centralForecast;
  const index = lastStatementBeforeStop(forecast.points, workChangeDate);
  const opening = forecast.points[index];
  const last = forecast.points.at(-1);
  if (
    !opening ||
    !last ||
    workChangeDate > last.date ||
    !(withdrawalRate > 0 && withdrawalRate <= 1)
  )
    return null;

  const schedule = remainingSchedule(centralForecast, opening.date);
  const scheduled = new Set(schedule.map((p) => p.id));
  const ids = scenario.accounts
    .filter((a) => a.assetType !== "property" && !scheduled.has(a.id))
    .map((a) => a.id);
  const price = (1 + assumption.annualInflation) ** (index / 12);
  const capital = financialCapital(opening.statement.balances, ids) / price;
  const annual =
    scenario.annualSpending *
    (1 + assumption.annualSpendingChange) ** (index / 12);
  const mortgage = remainingMortgage(centralForecast, schedule, index, last);
  const target = new Decimal(annual).div(withdrawalRate).plus(mortgage);
  return {
    date: opening.date,
    capital: settle(capital),
    annual: settle(annual),
    mortgage: settle(mortgage),
    target: settle(target),
  };
}
