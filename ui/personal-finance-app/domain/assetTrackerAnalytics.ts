import { addMonths, format, parseISO } from "date-fns";
import type { ReturnSchedule } from "finance-portfolio/history";
import { yearsBetween } from "finance-portfolio/returns";
import {
  type Account,
  type AccountId,
  effectiveExpectedReturn,
} from "./account";
import type { BalanceSnapshotView } from "./assetTrackerViews";
import { monthlyAmount, type RecurringFlow } from "./recurringFlow";

export {
  type AccountHistoryPoint,
  type BalanceEstimatePoint,
  buildAccountHistorySeries,
  buildBalanceEstimateSeries,
  buildExpectedTrajectory,
  type TrajectoryPoint,
} from "finance-portfolio/history";
export {
  computeCagr,
  computeMoneyWeightedReturn,
  type ExternalFlow,
  realRate,
} from "finance-portfolio/returns";

/**
 * Converts a past nominal amount into money-of-`toDate` using expected
 * inflation — e.g. a 2020 net worth restated in today's purchasing power.
 */
export function inflateToPresent(
  value: number,
  fromDate: string,
  toDate: string,
  inflation: number,
): number {
  return value * (1 + inflation) ** Math.max(yearsBetween(fromDate, toDate), 0);
}

export type ProjectionPoint = {
  date: string;
  projected: number;
  /** The projected value deflated into today's money */
  real?: number;
};

type ProjectionInput = {
  accountId: AccountId;
  schedule: ReturnSchedule;
  startDate: string;
  startBalance: number;
  flows: RecurringFlow[];
  months: number;
  /** Latest balances of other accounts, for formula flows leaving this one */
  liabilityBalances?: Record<AccountId, number>;
  /** For liabilities: once paid off, payments stop instead of accumulating */
  clampAtZero?: boolean;
};

function isFlowActive(flow: RecurringFlow, date: string): boolean {
  return (
    flow.startDate <= date && (flow.endDate == null || date <= flow.endDate)
  );
}

function applyFlow(
  balance: number,
  flow: RecurringFlow,
  input: ProjectionInput,
): number {
  if (flow.toAccountId === input.accountId) {
    return balance + monthlyAmount(flow, balance);
  }
  if (flow.fromAccountId !== input.accountId) return balance;

  const counterpartBalance =
    flow.toAccountId == null
      ? undefined
      : input.liabilityBalances?.[flow.toAccountId];
  return balance - monthlyAmount(flow, counterpartBalance);
}

function applyActiveFlows(
  balance: number,
  date: string,
  input: ProjectionInput,
): number {
  return input.flows
    .filter((flow) => isFlowActive(flow, date))
    .reduce((current, flow) => applyFlow(current, flow, input), balance);
}

/**
 * Projects an account balance forward month by month: compound at the
 * expected return in force that month (rate changes respected), then apply
 * the recurring flows targeting or leaving the account.
 *
 * Formula flows (e.g. credit card minimum payments) are evaluated against
 * the running balance when this account is the liability being paid down.
 * When this account is the *source* of a formula payment, the counterparty
 * liability's latest balance (from `liabilityBalances`) is used as a
 * constant approximation.
 */
export function buildProjection(input: ProjectionInput): ProjectionPoint[] {
  const start = parseISO(input.startDate);
  let balance = input.startBalance;
  const points: ProjectionPoint[] = [
    { date: input.startDate, projected: Math.round(balance * 100) / 100 },
  ];
  for (let month = 1; month <= input.months; month++) {
    const date = format(addMonths(start, month), "yyyy-MM-dd");
    const rate = effectiveExpectedReturn(input.schedule, date);
    balance *= (1 + rate) ** (1 / 12);
    balance = applyActiveFlows(balance, date, input);
    if (input.clampAtZero && balance > 0) balance = 0;
    points.push({ date, projected: Math.round(balance * 100) / 100 });
  }
  return points;
}

type PortfolioProjectionAccount = Pick<
  Account,
  "id" | "expectedAnnualReturn" | "expectedReturnChanges"
> & {
  isOpen: boolean;
  latestBalance: number | null;
};

/**
 * Whole-portfolio projection: each open account projected from its latest
 * balance, then summed on the shared monthly grid. Transfers between owned
 * accounts cancel out of the total, so only external flows move it.
 */
export function buildPortfolioProjection(input: {
  accounts: PortfolioProjectionAccount[];
  flows: RecurringFlow[];
  startDate: string;
  months: number;
}): ProjectionPoint[] {
  const openAccounts = input.accounts.filter((account) => account.isOpen);
  const liabilityBalances = Object.fromEntries(
    openAccounts.map((account) => [account.id, account.latestBalance ?? 0]),
  );
  const perAccount = openAccounts.map((account) =>
    buildProjection({
      accountId: account.id,
      schedule: account,
      startDate: input.startDate,
      startBalance: account.latestBalance ?? 0,
      flows: input.flows,
      months: input.months,
      liabilityBalances,
      clampAtZero: (account.latestBalance ?? 0) < 0,
    }),
  );
  const grid = perAccount[0];
  if (!grid) return [];
  return grid.map((point, i) => ({
    date: point.date,
    projected:
      Math.round(
        perAccount.reduce(
          (sum, projection) => sum + (projection[i]?.projected ?? 0),
          0,
        ) * 100,
      ) / 100,
  }));
}

/** Adds inflation-adjusted values (today's money) to a projection */
export function addRealValues(
  points: ProjectionPoint[],
  inflation: number,
): ProjectionPoint[] {
  const startDate = points[0]?.date;
  if (startDate == null) return points;
  return points.map((point) => ({
    ...point,
    real:
      Math.round(
        (point.projected /
          (1 + inflation) ** yearsBetween(startDate, point.date)) *
          100,
      ) / 100,
  }));
}

/** First projected date at or above the target, or null if never reached */
export function projectedDateForTarget(
  points: ProjectionPoint[],
  target: number,
): string | null {
  return points.find((point) => point.projected >= target)?.date ?? null;
}

/**
 * If the recorded balance already meets the target (>= it), the date it was
 * reached — the start of the current unbroken run at or above the target.
 * Returns null when the latest balance is still below the target.
 */
export function dateTargetReached(
  snapshots: BalanceSnapshotView[],
  target: number,
): string | null {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const last = sorted.at(-1);
  if (!last || last.balance < target) return null;
  let reached = last.date;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const snapshot = sorted[i];
    if (snapshot && snapshot.balance >= target) {
      reached = snapshot.date;
    } else {
      break;
    }
  }
  return reached;
}
