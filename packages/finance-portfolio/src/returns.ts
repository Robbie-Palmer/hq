import { Decimal } from "finance-money";
import { residual } from "./ledger";

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

export type ValuedBalance = { date: string; balance: number };

export function yearsBetween(fromDate: string, toDate: string): number {
  return (
    (new Date(toDate).getTime() - new Date(fromDate).getTime()) / MS_PER_YEAR
  );
}

/**
 * Compound annual growth rate from the first positive balance to the latest
 * snapshot. Returns null when there is no meaningful growth period (fewer
 * than two snapshots, no positive starting balance, or zero elapsed time).
 *
 * Contributions count as balance growth. Prefer
 * computeMoneyWeightedReturn when transfer records are available.
 */
export function computeCagr(snapshots: readonly ValuedBalance[]): number | null {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const start = sorted.find((s) => s.balance > 0);
  const end = sorted.at(-1);
  if (!start || !end) return null;
  const years = yearsBetween(start.date, end.date);
  if (years <= 0) return null;
  const ratio = end.balance / start.balance;
  // A negative end balance gives a negative ratio, and a fractional power of a
  // negative number is NaN — guard so it never leaks into charts/formatting.
  // A zero ratio is fine: it yields a clean -100% (total loss).
  if (ratio < 0) return null;
  const cagr = ratio ** (1 / years) - 1;
  return Number.isFinite(cagr) ? cagr : null;
}

/** Money in (+) or out (-) of an account on a date, e.g. a recorded transfer */
export type ExternalFlow = {
  date: string;
  amount: number;
};

/**
 * Annualised growth rate adjusted for contributions: the internal rate of
 * return that grows the starting balance, plus each recorded in/out flow
 * from its own date, into the final balance. Falls back to the plain CAGR
 * when no flows are recorded in the period (the two are then identical).
 *
 * Only flows the tracker knows about (recorded transfers) can be excluded —
 * balance jumps from unrecorded contributions still read as growth.
 */
export function computeMoneyWeightedReturn(
  snapshots: readonly ValuedBalance[],
  flows: readonly ExternalFlow[],
): number | null {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const start = sorted.find((s) => s.balance > 0);
  const end = sorted.at(-1);
  if (!start || !end) return null;
  const years = yearsBetween(start.date, end.date);
  if (years <= 0) return null;

  const periodFlows = flows.filter(
    (flow) => flow.date > start.date && flow.date <= end.date,
  );
  if (periodFlows.length === 0) return computeCagr(snapshots);

  // Solve start*(1+r)^T + sum(flow*(1+r)^(T-t)) = end for r by bisection
  const value = (rate: number): number => {
    let total = start.balance * (1 + rate) ** years;
    for (const flow of periodFlows) {
      total += flow.amount * (1 + rate) ** yearsBetween(flow.date, end.date);
    }
    return total - end.balance;
  };

  let low = -0.9999;
  let high = 10;
  if (value(low) > 0 || value(high) < 0) return null; // no root in range
  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    if (value(mid) > 0) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return (low + high) / 2;
}

/** The real (inflation-adjusted) equivalent of a nominal annual rate */
export function realRate(nominal: number, inflation: number): number {
  return (1 + nominal) / (1 + inflation) - 1;
}

export type LinkedReturnPoint = {
  date: string;
  totalReturn: number;
};

/**
 * Links Modified Dietz returns between observed balances. An external flow is
 * weighted by the fraction of the period that follows it. Balance observations
 * are end-of-day, so a flow on the closing date has zero time invested.
 */
export function computeLinkedModifiedDietz(
  balances: readonly ValuedBalance[],
  flows: readonly ExternalFlow[],
): LinkedReturnPoint[] {
  const [first, ...rest] = balances.toSorted((a, b) => a.date.localeCompare(b.date));
  if (!first || !rest.length || first.balance <= 0) return [];
  const orderedFlows = flows
    .filter(({ date }) => date > first.date)
    .toSorted((a, b) => a.date.localeCompare(b.date));
  let flowIndex = 0;
  let previous = first;
  let growth = 1;
  const points = [{ date: first.date, totalReturn: 0 }];
  for (const balance of rest) {
    const duration = yearsBetween(previous.date, balance.date);
    if (duration <= 0 || balance.balance < 0) return [];
    let weightedCapital = new Decimal(previous.balance);
    let netFlow = new Decimal(0);
    let flow = orderedFlows[flowIndex];
    while (flow != null && flow.date <= balance.date) {
      netFlow = netFlow.plus(flow.amount);
      weightedCapital = weightedCapital.plus(new Decimal(flow.amount).times(yearsBetween(flow.date, balance.date)).div(duration));
      flow = orderedFlows[++flowIndex];
    }
    if (weightedCapital.lte(0)) return [];
    const periodReturn = residual(previous.balance, balance.balance, { deposits: netFlow.toNumber() }) / weightedCapital.toNumber();
    growth *= 1 + periodReturn;
    if (periodReturn < -1 || !Number.isFinite(growth)) return [];
    points.push({ date: balance.date, totalReturn: growth - 1 });
    previous = balance;
  }
  return points;
}

export function annualizeHistoricalReturn(
  totalReturn: number,
  startDate: string,
  endDate: string,
): number | null {
  const years = yearsBetween(startDate, endDate);
  if (years < 365 / 365.25 || totalReturn < -1) return null;
  const annual = (1 + totalReturn) ** (1 / years) - 1;
  return Number.isFinite(annual) ? annual : null;
}
