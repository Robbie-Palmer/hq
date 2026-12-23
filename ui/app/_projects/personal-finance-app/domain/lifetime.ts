import { nextPensionAccess } from "finance-portfolio";
import {
  projectRetirementReserve,
  type RetirementCapitalForecast,
} from "./retirementCapital";
import type { RetirementProjectionRangeComparison } from "./retirementProjectionRange";

function milestones(
  { accounts, points }: RetirementCapitalForecast,
  stop: number,
) {
  const events = new Map<string, string[]>();
  function mark(index: number, label: string) {
    const date = points[index]?.date;
    if (date) events.set(date, [...(events.get(date) ?? []), label]);
  }
  mark(stop, "Stop work");
  mark(
    points.findIndex((p) => p.spendingShortfall > 0),
    "First shortfall",
  );
  points.forEach((p, i) => {
    if (p.housingReleases.length) mark(i, "Home equity released");
  });
  for (const { id, kind, name, accessibleFrom, balance } of accounts) {
    if (kind === "debt" && balance < 0) {
      mark(
        points.findIndex((p) => p.statement.balances[id] === 0),
        `${name} paid off`,
      );
    }
    if (accessibleFrom && points[0] && accessibleFrom > points[0].date) {
      mark(
        points.findIndex((p) => p.date >= accessibleFrom),
        `${name} available`,
      );
    }
  }
  return [...events].sort(([a], [b]) => a.localeCompare(b));
}

type Statement = {
  date: string;
  openingSnapshot?: boolean;
  balances: { accessible: number };
  shortfall: number;
};

function lowestBalance(statements: Statement[]) {
  return statements.reduce<Statement | undefined>(
    (low, row) =>
      low && low.balances.accessible <= row.balances.accessible ? low : row,
    undefined,
  );
}

function fundingSummary(
  statements: Statement[],
  accounts: RetirementCapitalForecast["accounts"],
  retirementDate: string,
) {
  const nextAccess = nextPensionAccess({ accounts, retirementDate });
  const months = statements.filter((row) => !row.openingSnapshot);
  const bridge = months.filter(
    ({ date }) => date >= retirementDate && (!nextAccess || date < nextAccess),
  );
  // A statement on the stop date already includes that period's spending.
  // Only an opening snapshot can represent the starting balance on that day.
  const beforeStop = statements.findLast(
    (row) =>
      row.date < retirementDate ||
      (row.openingSnapshot && row.date === retirementDate),
  );
  return {
    beforeStop,
    nextAccess,
    bridgeLow: lowestBalance(bridge),
    firstGap: months.find((row) => row.shortfall > 0),
    lowest: lowestBalance(months),
  };
}

export function lifetimeTimeline({
  centralForecast,
  workChangeDate,
}: Pick<
  RetirementProjectionRangeComparison,
  "centralForecast" | "workChangeDate"
>) {
  const { forecast, assumption, scenario } = centralForecast;
  const { points } = forecast;
  const dates = points.map((p) => p.date);
  // Work and access can change between statements, including after a short February.
  const stop = dates.findIndex((date) => date >= workChangeDate);
  const statements = points.map((p, time) => {
    const price = (1 + assumption.annualInflation) ** (time / 12);
    return {
      date: p.date,
      openingSnapshot: p.openingSnapshot,
      shortfall: p.spendingShortfall / price,
      unallocated: p.statement.unallocated / price,
      balances: {
        time,
        accessible: p.accessibleCapital / price,
        pension: p.restrictedPensionCapital / price,
        property: p.retainedHomeEquity / price,
        other: p.otherRestrictedCapital / price,
        debt: (0 - p.liabilities) / price,
      },
    };
  });
  const funding = fundingSummary(statements, forecast.accounts, workChangeDate);
  return {
    dates,
    startDate: scenario.startDate,
    data: statements.map((row) => row.balances),
    stop,
    events: milestones(forecast, stop),
    funding,
    reserve: funding.firstGap
      ? projectRetirementReserve(scenario, assumption.annualInflation)
      : null,
    unallocated: statements.reduce((sum, row) => sum + row.unallocated, 0),
  };
}
