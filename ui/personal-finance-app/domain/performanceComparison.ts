import { differenceInCalendarDays, parseISO } from "date-fns";
import {
  type LinkedReturnPoint,
  yearsBetween,
} from "finance-portfolio/returns";
import {
  observedPounds,
  type PerformanceSeries,
} from "./historicalPerformance";

export function performanceHistory(
  points: readonly LinkedReturnPoint[],
  currency: string,
) {
  let peak = 1;
  const months = new Map<number, number>();
  return points.map(({ date, totalReturn }) => {
    const growth = 1 + totalReturn;
    peak = Math.max(peak, growth);
    const month = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
    months.set(month, growth);
    const prior = months.get(month - 12);
    const annual = prior != null && prior > 0 ? growth / prior : null;
    const inflation =
      annual == null
        ? null
        : observedPounds(
            1,
            `${String(Number(date.slice(0, 4)) - 1) + date.slice(4, 7)}-01`,
            date,
            currency,
          );
    return {
      date,
      totalReturn,
      drawdown: growth / peak - 1,
      rolling: annual == null ? undefined : annual - 1,
      real:
        annual == null || inflation == null
          ? undefined
          : annual / inflation - 1,
    };
  });
}

// Use only adjacent observations, never extrapolate a missing start or end.
// Interpolation assumes a steady compound rate within a valuation interval.
function indexAt(index: readonly LinkedReturnPoint[], date: string) {
  const i = index.findIndex((point) => point.date >= date);
  const right = index[i];
  if (!right) return null;
  if (right.date === date) return 1 + right.totalReturn;
  const left = index[i - 1];
  if (
    !left ||
    differenceInCalendarDays(parseISO(right.date), parseISO(left.date)) > 45
  )
    return null;
  const weight =
    yearsBetween(left.date, date) / yearsBetween(left.date, right.date);
  return (
    (1 + left.totalReturn) ** (1 - weight) * (1 + right.totalReturn) ** weight
  );
}

function validPrice(index: readonly LinkedReturnPoint[], date: string) {
  const level = indexAt(index, date);
  return level != null && level > 0 ? level : null;
}
function dailyFlows(
  externalFlows: PerformanceSeries["externalFlows"],
  start: string,
  end: string,
) {
  // Valuations are end-of-day. A simultaneous deposit and withdrawal
  // must have the same effect in either input order.
  const daily = new Map<string, number>();
  for (const { date, amount } of externalFlows) {
    if (date > start && date <= end)
      daily.set(date, (daily.get(date) ?? 0) + amount);
  }
  return [...daily]
    .filter(([, amount]) => amount !== 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amount]) => ({ date, amount }));
}
export function replayBenchmark(
  series: Pick<PerformanceSeries, "balances" | "externalFlows">,
  index: readonly LinkedReturnPoint[],
  start: string,
  end: string,
  annualFee: number,
) {
  const balances = series.balances.filter(
    ({ date }) => date >= start && date <= end,
  );
  const first = balances[0];
  const opening = validPrice(index, start);
  if (
    !opening ||
    !first ||
    first.balance <= 0 ||
    first.date !== start ||
    balances.at(-1)?.date !== end ||
    !(annualFee >= 0 && annualFee < 1)
  )
    return [];
  const flows = dailyFlows(series.externalFlows, start, end);
  return replayBalances(
    balances,
    index,
    start,
    first.balance / opening,
    annualFee,
    flows,
  );
}

function replayBalances(
  balances: PerformanceSeries["balances"],
  index: readonly LinkedReturnPoint[],
  start: string,
  openingUnits: number,
  annualFee: number,
  flows: PerformanceSeries["externalFlows"],
) {
  let units = openingUnits;
  let beforeFees = units;
  let i = 0;
  const points = [];
  for (const { date, balance } of balances) {
    const level = validPrice(index, date);
    if (level == null) return [];
    let flow = flows[i];
    while (flow && flow.date <= date) {
      const price = validPrice(index, flow.date);
      if (price == null) return [];
      units +=
        flow.amount /
        (price * (1 - annualFee) ** yearsBetween(start, flow.date));
      beforeFees += flow.amount / price;
      if (units < -1e-8) return [];
      flow = flows[++i];
    }
    const benchmark =
      units * level * (1 - annualFee) ** yearsBetween(start, date);
    if (!Number.isFinite(benchmark)) return [];
    points.push({
      date,
      balance,
      benchmark,
      feeDrag: beforeFees * level - benchmark,
    });
  }
  return points;
}

// Total returns already include reinvested income. Annual data has no
// intrayear path, so compound evenly through a year with a known return.
export function annualBenchmark(
  years: readonly (readonly [number, number | null])[],
  start: string,
  end: string,
) {
  const points: LinkedReturnPoint[] = [];
  const data = new Map(years);
  let growth = 1;
  const last = Number(end.slice(0, 4)) - (end.endsWith("-01-01") ? 1 : 0);
  for (let year = Number(start.slice(0, 4)); year <= last; year++) {
    const rate = data.get(year);
    if (rate == null) return [];
    for (let m = 0; m <= 12; m++) {
      const date = new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
      if (points.at(-1)?.date !== date)
        points.push({ date, totalReturn: growth * (1 + rate) ** (m / 12) - 1 });
    }
    growth *= 1 + rate;
  }
  return points;
}
