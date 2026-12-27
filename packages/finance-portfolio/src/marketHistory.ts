import { Money, settle } from "finance-money";

export type Quote = { date: string; price: number };
export type Position = { date: string; units: number; cashMinor: number; closingMinor: number | null };
export type RateChange = { date: string; percent: number };

function byDate(a: { date: string }, b: { date: string }) {
  return a.date.localeCompare(b.date);
}

/** Compare accumulating share classes in the same currency on mutual trading days only. */
export function matchedPrices(fund: readonly Quote[], tracker: readonly Quote[]) {
  const prices = new Map(tracker.map(q => [q.date, q.price]));
  return fund.flatMap(({ date, price }) => {
    const benchmark = prices.get(date);
    return benchmark === undefined ? [] : [{ date, price, benchmark }];
  }).sort(byDate);
}

/** Gross cash illustration, using the prevailing annual rate on each day, ACT/365. */
export function performancePath(
  quotes: readonly { date: string; price: number; benchmark?: number }[],
  rates: readonly RateChange[],
) {
  const first = quotes[0];
  if (!first) return [];
  let previous = first.date;
  let cash = 100;
  let index = rates.findLastIndex(r => r.date <= previous);
  function accrue(until: string) {
    const days = (Date.parse(until) - Date.parse(previous)) / 86400000;
    if (days < 0 || !Number.isInteger(days)) throw new Error("Invalid quote order");
    cash *= (1 + (rates[index]?.percent ?? 0) / 36500) ** days;
    previous = until;
  }
  return quotes.map(({ date, price, benchmark }) => {
    let next = rates[index + 1];
    while (next && next.date <= date) {
      accrue(next.date);
      index++;
      next = rates[index + 1];
    }
    accrue(date);
    return {
      date, fund: settle(100 * (price / first.price - 1)),
      tracker: first.benchmark && benchmark ? settle(100 * (benchmark / first.benchmark - 1)) : undefined,
      cash: index < 0 ? undefined : settle(cash - 100),
    };
  });
}

/** Never infer historical units from today's allocation. An intervening funding
 * event invalidates a position until a new unit count and cash balance are known. */
export function positionHistory(
  quotes: readonly Quote[],
  positions: readonly Position[],
  balances: readonly { date: string; balance: number }[],
  movements: readonly { date: string; amount: number }[],
) {
  const prices = new Map(quotes.map(q => [q.date, q.price]));
  const observations = new Map(positions.map(p => [p.date, p]));
  const recorded = new Map(balances.map(b => [b.date, b.balance]));
  const changes = new Set(movements.filter(m => m.amount !== 0).map(m => m.date));
  const dates = new Set([...prices.keys(), ...observations.keys(), ...recorded.keys(), ...changes]);
  const ordered = [...positions].sort(byDate);
  const uncertain = new Set(
    ordered.filter((position, index) => {
      const next = ordered[index + 1];
      return (
        next !== undefined &&
        (next.units !== position.units || next.cashMinor !== position.cashMinor)
      );
    }),
  );
  let last: Position | undefined;
  return [...dates].sort((a, b) => a.localeCompare(b)).map(date => {
    if (changes.has(date)) last = undefined;
    const position = observations.get(date);
    if (position) last = position;
    const price = prices.get(date);
    const statement = position?.closingMinor == null ? undefined : position.closingMinor / 100;
    const balance = recorded.get(date);
    const estimate = last && !uncertain.has(last) && price !== undefined && statement == null && balance == null
      ? new Money("GBP", price).times(last.units).plus(new Money("GBP", last.cashMinor).times("0.01")).settled().amount.toNumber()
      : undefined;
    return { date, price, balance, statement, estimate, positionDate: last?.date };
  });
}
