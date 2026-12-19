import { Decimal, settle, sumAmounts } from "finance-money";
import { closingBalance, growBalance } from "./ledger";
import { type ExternalFlow, type ValuedBalance, yearsBetween } from "./returns";

export type ReturnSchedule = {
  expectedAnnualReturn: number;
  expectedReturnChanges?: readonly { date: string; rate: number }[];
};

/** The expected annual return in force on a given date */
export function effectiveExpectedReturn(account: ReturnSchedule, date: string): number {
  const applied = (account.expectedReturnChanges ?? [])
    .filter((change) => change.date <= date)
    .sort((a, b) => a.date.localeCompare(b.date));
  return applied[applied.length - 1]?.rate ?? account.expectedAnnualReturn;
}

export type TrajectoryPoint = {
  date: string;
  actual: number;
  expected: number;
};

export type AccountHistoryPoint = {
  date: string;
  actual?: number;
  expected?: number;
  /** Cumulative external capital paid into the account, net of withdrawals. */
  contributed?: number;
};

export type BalanceEstimatePoint = {
  date: string;
  /** Confirmed balance on this exact date, when one was recorded. */
  actual?: number;
  /** Best balance for totals: confirmed on valuation dates, estimated otherwise. */
  estimated: number;
  /** Estimate immediately before a confirmed balance resets the projection. */
  expected: number;
};

/**
 * Compounds `principal` from `fromDate` to `toDate`, splitting the span at any
 * scheduled rate-change boundaries so a change mid-interval is applied from
 * its effective date rather than the rate at the interval start.
 */
function compoundAcrossSchedule(
  schedule: ReturnSchedule,
  principal: number,
  fromDate: string,
  toDate: string,
): number {
  const boundaries = (schedule.expectedReturnChanges ?? [])
    .map((change) => change.date)
    .filter((date) => date > fromDate && date < toDate)
    .sort((a, b) => a.localeCompare(b));
  let value = principal;
  let cursor = fromDate;
  for (const boundary of [...boundaries, toDate]) {
    const rate = effectiveExpectedReturn(schedule, cursor);
    value = growBalance(value, (1 + rate) ** Math.max(yearsBetween(cursor, boundary), 0) - 1);
    cursor = boundary;
  }
  return value;
}

function projectBalanceEstimate(
  schedule: ReturnSchedule,
  estimate: number | null,
  previousDate: string | null,
  date: string,
  flowAmount: number,
  actual: number | undefined,
): { expected: number | null; nextEstimate: number | null } {
  const hadEstimate = estimate != null;
  let projected = estimate;
  if (projected != null && previousDate != null) {
    projected = compoundAcrossSchedule(schedule, projected, previousDate, date);
  }
  if (projected == null && flowAmount !== 0) projected = 0;
  if (projected != null && (actual == null || hadEstimate)) {
    projected = closingBalance(projected, { deposits: flowAmount });
  }

  // The first confirmed valuation is the anchor. Later valuations retain
  // the pre-reset expectation so the chart can show the estimation error.
  const expected = actual != null && !hadEstimate ? actual : (projected ?? actual);
  return { expected: expected ?? null, nextEstimate: actual ?? projected };
}

/**
 * Estimates balances between confirmed valuations. Each confirmed balance
 * resets the estimate. Between them, dated capital flows are applied and the
 * running balance compounds at the expected return.
 *
 * `sampleDates` lets portfolio charts request estimates on their shared date
 * grid without turning those estimates into stored market valuations.
 */
export function buildBalanceEstimateSeries(
  schedule: ReturnSchedule,
  snapshots: readonly ValuedBalance[],
  flows: readonly ExternalFlow[] = [],
  sampleDates: string[] = [],
): BalanceEstimatePoint[] {
  const snapshotByDate = new Map(snapshots.map((snapshot) => [snapshot.date, snapshot.balance]));
  const flowsByDate = new Map<string, number>();
  for (const flow of flows) {
    flowsByDate.set(flow.date, sumAmounts(flowsByDate.get(flow.date) ?? 0, flow.amount));
  }
  const dates = Array.from(
    new Set([...snapshotByDate.keys(), ...flowsByDate.keys(), ...sampleDates]),
  ).sort((a, b) => a.localeCompare(b));

  const points: BalanceEstimatePoint[] = [];
  let estimate: number | null = null;
  let previousDate: string | null = null;

  for (const date of dates) {
    const actual = snapshotByDate.get(date);
    const flowAmount = flowsByDate.get(date) ?? 0;
    const projected = projectBalanceEstimate(
      schedule,
      estimate,
      previousDate,
      date,
      flowAmount,
      actual,
    );
    const expected = projected.expected;
    if (expected != null) {
      points.push({
        date,
        ...(actual == null ? {} : { actual }),
        estimated: settle(actual ?? expected),
        expected: settle(expected),
      });
    }

    estimate = projected.nextEstimate;
    if (estimate != null) previousDate = date;
  }

  return points;
}

/**
 * Expected-vs-actual series for forecast reconciliation. The expected curve
 * is anchored to the first recorded balance, compounds at the expected
 * annual return (honouring scheduled rate changes), and steps at each
 * recorded transfer in/out — so contributions and withdrawals move the
 * expected line without counting as performance. It is never re-anchored to
 * later actuals, so the remaining gap between the lines is pure over- or
 * under-performance against expectation.
 */
export function buildExpectedTrajectory(
  schedule: ReturnSchedule,
  snapshots: readonly ValuedBalance[],
  flows: readonly ExternalFlow[] = [],
): TrajectoryPoint[] {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const first = sorted[0];
  if (!first) return [];
  const modeled = buildBalanceEstimateSeries(
    schedule,
    [first],
    flows.filter((flow) => flow.date > first.date),
    sorted.map((snapshot) => snapshot.date),
  );
  const expected = new Map(modeled.map((point) => [point.date, point.expected]));
  return sorted.map(({ date, balance }) => {
    const value = expected.get(date);
    if (value == null) throw new Error("Missing historical balance estimate");
    return { date, actual: balance, expected: value };
  });
}

/**
 * Adds an exact cumulative-capital series to the sparse actual/expected
 * trajectory. Capital-flow dates remain visible even where no market-value
 * snapshot exists; missing actual values stay missing rather than being
 * fabricated from contribution history.
 */
export function buildAccountHistorySeries(
  schedule: ReturnSchedule,
  snapshots: readonly ValuedBalance[],
  flows: readonly ExternalFlow[] = [],
  sampleDates: string[] = [],
): AccountHistoryPoint[] {
  const estimateByDate = new Map(
    buildBalanceEstimateSeries(schedule, snapshots, flows, sampleDates).map((point) => [
      point.date,
      point,
    ]),
  );
  const sortedFlows = [...flows].sort((a, b) => a.date.localeCompare(b.date));
  const dates = Array.from(
    new Set([...estimateByDate.keys(), ...sortedFlows.map((flow) => flow.date)]),
  ).sort((a, b) => a.localeCompare(b));

  let flowIndex = 0;
  let contributed = new Decimal(0);
  let hasContributionHistory = false;
  return dates.map((date) => {
    let flow = sortedFlows[flowIndex];
    while (flow && flow.date <= date) {
      contributed = contributed.plus(flow.amount);
      flowIndex++;
      hasContributionHistory = true;
      flow = sortedFlows[flowIndex];
    }
    const estimate = estimateByDate.get(date);
    return {
      date,
      ...(estimate?.actual == null ? {} : { actual: estimate.actual }),
      ...(snapshots.length === 0 || estimate == null ? {} : { expected: estimate.expected }),
      ...(hasContributionHistory ? { contributed: settle(contributed) } : {}),
    };
  });
}
