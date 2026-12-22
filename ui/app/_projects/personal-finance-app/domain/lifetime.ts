import type { RetirementCapitalForecast } from "./retirementCapital";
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

export function lifetimeTimeline({
  centralForecast,
  workChangeDate,
}: Pick<
  RetirementProjectionRangeComparison,
  "centralForecast" | "workChangeDate"
>) {
  const { forecast, assumption } = centralForecast;
  const { points } = forecast;
  const dates = points.map((p) => p.date);
  // Work and access can change between statements, including after a short February.
  const stop = dates.findIndex((date) => date >= workChangeDate);
  const data = points.map((p, time) => {
    const price = (1 + assumption.annualInflation) ** (time / 12);
    return {
      time,
      accessible: p.accessibleCapital / price,
      pension: p.restrictedPensionCapital / price,
      property: p.retainedHomeEquity / price,
      other: p.otherRestrictedCapital / price,
      debt: (0 - p.liabilities) / price,
    };
  });
  return { dates, data, stop, events: milestones(forecast, stop) };
}
