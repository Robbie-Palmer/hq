import {
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import { accountLiquidity, isLiability } from "./account";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import type { EmergencyFundAnalysis } from "./emergencyFund";
import {
  type DecisionStageGroup,
  type FutureCashFlow,
  forecastCashFlowAccountId,
  futureCashFlowForecastItems,
  futureCashFlowStageAccountId,
} from "./futureCashFlow";
import type { Money } from "./money";
import type { PortfolioFinancialIndependence } from "./portfolioReconciliation";
import { convertMoneyAtDate } from "./portfolioValuation";
import {
  accountMovementsBetween,
  buildRunwayScenarioProjection,
  calendarPaymentAccess,
  type RunwayScenarioPoint,
} from "./runwayForecast";
import { effectiveObservations } from "./valuation";

type CashEvent = {
  date: string;
  name: string;
  amount: number;
  accountId?: string;
  unfunded?: boolean;
  kind: "Actual" | "Committed" | "Estimate" | "Optional" | "Monthly forecast";
};
type Checkpoint = Pick<RunwayScenarioPoint, "date" | "accountBalances">;
type EventWindow = {
  end: string;
  ids: ReadonlySet<string>;
  balanceDates: ReadonlyMap<string, string>;
  convert: (value: Money) => number | null;
};

// A price, FX rate or another account can advance the portfolio valuation
// without recording a new balance in the account that funded a payment.
function openingBalanceDates(
  repository: AssetTrackerRepository,
  start: string,
) {
  // The repository orders snapshots by date. As in valueAccountAtDate,
  // holdings take precedence over balance snapshots when present.
  const dates = new Map(
    repository.snapshots
      .filter((s) => s.date <= start)
      .map((s) => [s.accountId, s.date]),
  );
  const holdings = effectiveObservations(
    repository.holdingObservations.filter((h) => h.validAt <= start),
  );
  for (const h of holdings.toSorted((a, b) =>
    a.validAt.localeCompare(b.validAt),
  )) {
    dates.set(h.accountId, h.validAt);
  }
  return dates;
}

function actualEvents(
  record: FutureCashFlow,
  balanceDates: EventWindow["balanceDates"],
  paid: string[],
  sameDay: { accountId: string; detail: string }[],
) {
  return record.stages.flatMap((stage) => {
    const name = stage.name ?? record.name;
    const accountId = futureCashFlowStageAccountId(stage);
    const balanceDate = balanceDates.get(accountId);
    return stage.actuals.flatMap((actual): CashEvent[] => {
      if (balanceDate != null && actual.date <= balanceDate) {
        const detail = [
          actual.date,
          name,
          `${record.currency} ${actual.amount}`,
          actual.direction,
        ].join(" · ");
        if (actual.date === balanceDate) sameDay.push({ accountId, detail });
        else paid.push(detail);
        return [];
      }
      const outgoing =
        actual.direction === "payment" || actual.direction === "return";
      return [
        {
          name,
          date: actual.date,
          accountId,
          kind: "Actual",
          amount: outgoing ? -actual.amount : actual.amount,
        },
      ];
    });
  });
}

function groupCosts(
  group: DecisionStageGroup,
  pending: string[],
  currency: string,
) {
  const events: CashEvent[] = [];
  for (const item of group.unresolvedCosts ?? []) {
    const name = `${group.name} · ${item.name}`;
    if (!item.date || !item.amount) {
      pending.push(
        [
          name,
          item.date ?? "No date",
          item.amount ? `${currency} ${item.amount}` : "Price needed",
        ].join(" · "),
      );
    } else {
      events.push({
        date: item.date,
        name,
        amount: -item.amount,
        kind: group.status === "considering" ? "Optional" : "Estimate",
      });
    }
  }
  return events;
}

function plannedEvents(record: FutureCashFlow, pending: string[]) {
  if (record.status === "cancelled" || record.status === "declined") return [];
  const groups = new Map(
    record.kind === "decision" ? record.groups?.map((g) => [g.id, g]) : [],
  );
  const events = [...groups.values()].flatMap((group) =>
    groupCosts(group, pending, record.currency),
  );
  const kinds = new Map(
    record.stages.map((stage) => {
      const group =
        "groupId" in stage && stage.groupId
          ? groups.get(stage.groupId)
          : undefined;
      return [stage.id, group?.status ?? record.status];
    }),
  );
  const items = futureCashFlowForecastItems([record], {
    decisionIds: [record.id],
    timing: "expected",
    amount: "expected",
  });
  for (const item of items) {
    const status = kinds.get(item.stageId);
    events.push({
      accountId: forecastCashFlowAccountId(item),
      name: item.name,
      date: item.date,
      amount: item.direction === "payment" ? -item.amount : item.amount,
      kind: paymentKind(status),
    });
  }
  return events;
}

function paymentKind(status: string | undefined) {
  if (status === "considering") return "Optional";
  return status === "selected" ? "Estimate" : "Committed";
}

export function cashCalendarEvents(
  records: readonly FutureCashFlow[],
  { end, ids, balanceDates, convert }: EventWindow,
) {
  const events: CashEvent[] = [];
  const pending: string[] = [];
  const paid: string[] = [];
  const sameDay: { accountId: string; detail: string }[] = [];
  for (const record of records) {
    const items = [
      ...actualEvents(record, balanceDates, paid, sameDay),
      ...plannedEvents(record, pending),
    ];
    for (const item of items) {
      if (item.date > end) continue;
      const amount = convert({
        amount: item.amount,
        currency: record.currency,
      });
      if (amount == null || (item.accountId && !ids.has(item.accountId))) {
        pending.push(
          `${item.name} · ${record.currency} ${Math.abs(item.amount)} · Check funding account or exchange rate`,
        );
      } else {
        events.push({ ...item, amount });
      }
    }
  }
  return { events, pending, paid, sameDay };
}

function isBaselineMovement(
  event: CashEvent,
): event is CashEvent & { accountId: string } {
  return (
    !event.unfunded &&
    event.accountId != null &&
    (event.kind === "Actual" || event.kind === "Committed")
  );
}

export function buildCashSchedule(
  repository: AssetTrackerRepository,
  spending: Pick<
    PortfolioFinancialIndependence,
    "representativeAnnualExpenditure" | "representativeAnnualCurrentExpenditure"
  >,
  start: string,
  today: string,
  months: number,
) {
  const accounts = Array.from(repository.accounts.values()).filter(
    (a) =>
      a.closedAt == null &&
      !isLiability(a.assetType) &&
      accountLiquidity(a) === "cash",
  );
  if (!accounts.length) return null;
  const ids = new Set(accounts.map((a) => a.id));
  const endDate = addMonths(parseISO(start > today ? start : today), months);
  const end = format(endDate, "yyyy-MM-dd");
  const items = cashCalendarEvents(repository.futureCashFlows, {
    end,
    ids,
    balanceDates: openingBalanceDates(repository, start),
    convert: (value) => convertMoneyAtDate(repository, value, start),
  });
  // Reconcile before the runway compounds balances and chooses which account
  // funds spending. Keep the events in the daily breakdown for auditability.
  const timeline = buildRunwayScenarioProjection({
    calendarMovements: items.events.filter(isBaselineMovement),
    repository,
    annualExpenditure: spending.representativeAnnualExpenditure,
    annualCurrentExpenditure: spending.representativeAnnualCurrentExpenditure,
    startDate: start,
    months: differenceInCalendarMonths(endDate, parseISO(start)),
    decisionSelection: {
      decisionIds: [],
      timing: "expected",
      amount: "expected",
    },
  }).filter((p) => p.date <= end);
  // Keep an inaccessible payment in the funding test and on its due date,
  // but do not fabricate a debit followed by a refund at the checkpoint.
  const canPay = calendarPaymentAccess(repository, start);
  const events = items.events.map((event) =>
    isBaselineMovement(event) &&
    event.date > start &&
    event.amount < 0 &&
    !canPay(event.accountId, event.date)
      ? { ...event, unfunded: true }
      : event,
  );
  return { accounts, ids, start, end, timeline, ...items, events };
}

// Keep full precision between dates. A balance displayed as zero should
// never trigger a funding gap because of conversion or subtraction noise.
function statementAmount(amount: number) {
  return Math.abs(amount) < 0.005 ? 0 : amount;
}

function balanceAt(point: Checkpoint, id: string) {
  return point.accountBalances[id] ?? 0;
}

function accountBalance(balances: ReadonlyMap<string, number>, id: string) {
  return balances.get(id) ?? 0;
}

// Show dated movements on their own days by taking them out of the monthly
// change. Recurring cash flows and transfers stay on the checkpoint.
function calendarDays(
  timeline: readonly Checkpoint[],
  ids: ReadonlySet<string>,
  events: readonly CashEvent[],
  opening: Checkpoint,
  today: string,
  end: string,
) {
  const byDay = new Map<string, CashEvent[]>([
    [today, []],
    [end, []],
  ]);
  function add(item: CashEvent) {
    const date = item.date < opening.date ? opening.date : item.date;
    const day = byDay.get(date) ?? [];
    day.push(item);
    byDay.set(date, day);
  }
  for (const event of events) add(event);
  const baseline = events.filter(isBaselineMovement);
  let previous = opening;
  for (const point of timeline.slice(1)) {
    const movements = accountMovementsBetween(
      baseline,
      previous.date,
      point.date,
    );
    for (const accountId of ids) {
      const before = balanceAt(previous, accountId);
      const after = balanceAt(point, accountId);
      add({
        date: point.date,
        accountId,
        name: "Income, transfers, spending and growth",
        kind: "Monthly forecast",
        amount: after - before - (movements.get(accountId) ?? 0),
      });
    }
    previous = point;
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function reserveValuation(sources?: EmergencyFundAnalysis["sources"]) {
  const sourceByAccount = new Map(sources?.map((s) => [s.accountId, s]));
  return (id: string, amount: number) => {
    if (!sources || amount <= 0) return amount;
    const source = sourceByAccount.get(id);
    if (!source?.included) return 0;
    return Math.max(
      0,
      amount * (1 - source.policy.capitalRiskRate) -
        source.policy.withdrawalFee,
    );
  };
}

export function projectCashCalendar(
  schedule: {
    timeline: readonly Checkpoint[];
    ids: ReadonlySet<string>;
    events: readonly CashEvent[];
    end: string;
  },
  reserve: number,
  today: string,
  sources?: EmergencyFundAnalysis["sources"],
) {
  const { timeline, ids, events, end } = schedule;
  const opening = timeline[0];
  if (!opening) return null;
  const balances = new Map(
    Array.from(ids, (id) => [id, balanceAt(opening, id)] as const).filter(
      ([, amount]) => amount !== 0,
    ),
  );
  const asOf = today > opening.date ? today : opening.date;
  const byDay = calendarDays(timeline, ids, events, opening, asOf, end);
  const reserveValue = reserveValuation(sources);
  let unassigned = 0;
  const history = byDay.map(([date, items]) => {
    for (const item of items) {
      if (item.unfunded) continue;
      if (item.date <= opening.date && isBaselineMovement(item)) continue;
      if (item.accountId)
        balances.set(
          item.accountId,
          accountBalance(balances, item.accountId) + item.amount,
        );
      else unassigned += item.amount;
    }
    let cash = unassigned;
    let eligible = unassigned;
    for (const [id, amount] of balances) {
      cash += amount;
      eligible += reserveValue(id, amount);
    }
    return {
      date,
      items,
      cash: statementAmount(cash),
      headroom: statementAmount(eligible - reserve),
      balances: new Map(
        Array.from(balances, ([id, amount]) => [id, statementAmount(amount)]),
      ),
    };
  });
  const days = history.filter((d) => d.date >= asOf && d.date <= end);
  const [first, ...remaining] = days;
  if (!first) return null;
  type Day = (typeof days)[number];
  const lowestBy = (value: (day: Day) => number) =>
    remaining.reduce((a, b) => (value(a) <= value(b) ? a : b), first);
  const cashLow = lowestBy((day) => day.cash);
  const low = lowestBy((day) => day.headroom);
  const accounts = Array.from(ids, (id) => {
    const amount = (day: Day) => accountBalance(day.balances, id);
    const lowest = lowestBy(amount);
    return {
      id,
      date: lowest.date,
      balance: amount(lowest),
      available: Math.max(0, Math.min(amount(lowest), low.headroom)),
    };
  });
  const firstBreach = days.find(
    (day) =>
      day.items.some((item) => item.unfunded) ||
      day.headroom < 0 ||
      [...day.balances.values()].some((value) => value < 0),
  );
  const available = firstBreach
    ? 0
    : Math.min(
        low.headroom,
        accounts.reduce((sum, a) => sum + a.available, 0),
      );
  return { days, low, cashLow, accounts, firstBreach, available };
}
