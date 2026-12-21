import type { Account } from "./account";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import type { NetWorthDataPoint } from "./assetTrackerViews";
import { ownershipShare } from "./household";
import type { IncomeRecord } from "./incomeRecord";

export type PayWindow = {
  opening: NetWorthDataPoint;
  closing: NetWorthDataPoint;
  receipts: (IncomeRecord & { from?: string; through?: string })[];
  monthly: boolean;
  openingIsPayday?: boolean;
};

const payer = (row: IncomeRecord) => row.memberId;

const monthIndex = (date: string) =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

function monthEnds(points: NetWorthDataPoint[]) {
  return new Map(points.map((p) => [monthIndex(p.date), p]));
}

// A month-end estimate can follow an exact payday in the same month.
// Start at that payday so neither the pay nor the savings count twice.
function monthlyWindow(
  household: Map<number, NetWorthDataPoint>,
  personal: Map<number, NetWorthDataPoint>,
  previous: NetWorthDataPoint | undefined,
  close: NetWorthDataPoint,
  rows: IncomeRecord[],
): PayWindow | undefined {
  const month = monthIndex(close.date);
  const sameMonth = previous && monthIndex(previous.date) === month;
  const opening = sameMonth ? previous : household.get(month - 1);
  const from = sameMonth ? previous.date : personal.get(month - 1)?.date;
  if (!opening || !from) return;
  const receipts = rows.map((row) => ({ ...row, from, through: close.date }));
  // A matching payday can also be the opening of the next exact interval.
  const closing =
    rows.at(-1)?.date === close.date ? close : household.get(month);
  if (closing) return { opening, closing, receipts, monthly: true };
}

function* receiptGroups(
  points: NetWorthDataPoint[],
  receipts: IncomeRecord[],
  closes: Map<number, NetWorthDataPoint>,
) {
  const paydays = new Set(receipts.map((r) => r.date));
  let cursor = 0;
  for (const [index, closing] of points.entries()) {
    const payday = paydays.has(closing.date);
    if (!payday && closing !== closes.get(monthIndex(closing.date))) continue;
    const first = cursor;
    let next = receipts[cursor];
    while (next && next.date <= closing.date) {
      cursor++;
      next = receipts[cursor];
    }
    if (cursor > first)
      yield {
        index,
        closing,
        payday,
        prior: receipts[first - 1],
        rows: receipts.slice(first, cursor),
      };
  }
}

// Close exact pay periods independently. An unmatched receipt can use
// monthly balances without changing how earlier paydays were reconciled.
function singlePayerWindows(
  points: NetWorthDataPoint[],
  receipts: IncomeRecord[],
  household: Map<number, NetWorthDataPoint>,
): PayWindow[] {
  const byDate = new Map(points.map((p) => [p.date, p]));
  const closes = monthEnds(points);
  const windows: PayWindow[] = [];
  for (const { index, closing, payday, prior, rows } of receiptGroups(
    points,
    receipts,
    closes,
  )) {
    const opening = prior ? byDate.get(prior.date) : points[index - 1];
    if (payday && rows.length === 1 && opening) {
      windows.push({
        opening,
        closing,
        receipts: rows,
        monthly: false,
        openingIsPayday: !!prior,
      });
    } else {
      const monthly = monthlyWindow(
        household,
        closes,
        windows.at(-1)?.closing,
        closing,
        rows,
      );
      if (monthly) windows.push(monthly);
    }
  }
  return windows;
}

function activeOn(account: Account, date: string) {
  return (
    account.createdAt <= date && (!account.closedAt || date < account.closedAt)
  );
}

// A joint update only proves receipt when the earner has no personal cash
// account open on that date. Keep earlier personal observations intact.
function cashDates(repository: AssetTrackerRepository, member: string) {
  const personal: Account[] = [];
  const shared: Account[] = [];
  for (const [id, account] of repository.accounts) {
    const owner = repository.incomeContext?.ownership[id];
    if (
      account.assetType !== "cash" ||
      !owner ||
      !ownershipShare(owner, member)
    )
      continue;
    (owner.kind === "personal" ? personal : shared).push(account);
  }
  if (!personal.length && !shared.length) return;
  const dates = new Set<string>();
  for (const row of repository.snapshots) {
    const accounts = personal.some((account) => activeOn(account, row.date))
      ? personal
      : shared;
    if (
      accounts.some(
        (account) =>
          account.id === row.accountId && activeOn(account, row.date),
      )
    )
      dates.add(row.date);
  }
  return dates;
}

// Each person has a distinct (opening, closing] interval. For example, a
// Friday salary following a Thursday valuation belongs to the next interval.
function receiptsByClose(
  receipts: IncomeRecord[],
  closes: Map<number, NetWorthDataPoint>,
  observations: Map<string | undefined, Set<string> | undefined>,
) {
  const byMonth = new Map<number, PayWindow["receipts"]>();
  const starts = new Map<string | undefined, number>();
  const household = new Map(
    Array.from(closes, ([month, point]) => [month, point.date]),
  );
  const dates = new Map<string | undefined, Map<number, string>>();
  for (const [member, cash] of observations) {
    if (cash)
      dates.set(
        member,
        new Map([...cash].map((date) => [monthIndex(date), date])),
      );
  }
  for (const row of receipts) {
    const cash = dates.get(payer(row)) ?? household;
    const month = monthIndex(row.date);
    const close = cash.get(month);
    const end = close && row.date > close ? month + 1 : month;
    if (!starts.has(row.memberId)) starts.set(row.memberId, end);
    const from = cash.get(end - 1);
    const through = cash.get(end);
    if (!from || !through) continue;
    const rows = byMonth.get(end) ?? [];
    rows.push({ ...row, from, through });
    byMonth.set(end, rows);
  }
  return { byMonth, starts };
}

function windowsForSeries(
  repository: AssetTrackerRepository,
  points: NetWorthDataPoint[],
  receipts: IncomeRecord[],
): PayWindow[] {
  const members = new Set(receipts.map(payer));
  const observations = new Map(
    [...members].map((id) => [id, id ? cashDates(repository, id) : undefined]),
  );
  const closes = monthEnds(points);
  const { byMonth, starts } = receiptsByClose(receipts, closes, observations);
  // An earner joins in the first interval that can include their pay.
  // Earlier single-earner paydays keep their exact balance matches.
  const joined = [...starts].sort((a, b) => a[1] - b[1]);
  const first = joined[0]?.[0];
  const jointStart = joined[1]?.[1] ?? Infinity;
  const cash = observations.get(first);
  const eligible = points.filter(
    (point) =>
      monthIndex(point.date) < jointStart && (!cash || cash.has(point.date)),
  );
  const windows = singlePayerWindows(
    eligible,
    receipts.filter((row) => row.memberId === first),
    closes,
  );
  for (const [month, closing] of closes) {
    if (month < jointStart) continue;
    const opening = closes.get(month - 1);
    const payments = byMonth.get(month);
    const active = joined.filter(([, start]) => start <= month);
    if (
      !opening ||
      !payments ||
      new Set(payments.map(payer)).size !== active.length
    )
      continue;
    windows.push({ opening, closing, receipts: payments, monthly: true });
  }
  return windows;
}

// A legacy household total already includes every earner. Reconcile those
// series separately so new individual receipts don't erase earlier periods
// or require another household total every month.
export function payWindows(
  repository: AssetTrackerRepository,
  points: NetWorthDataPoint[],
): PayWindow[] {
  const lastClose = points.at(-1)?.date;
  if (!lastClose) return [];
  const receipts = (
    repository.incomeContext?.receipts ?? repository.incomeHistory
  )
    .filter((row) => row.date <= lastClose)
    .sort((a, b) => a.date.localeCompare(b.date));
  const series: IncomeRecord[][] = [];
  for (const receipt of receipts) {
    const current = series.at(-1);
    if (current && Boolean(current[0]?.memberId) === Boolean(receipt.memberId))
      current.push(receipt);
    else series.push([receipt]);
  }
  return series.flatMap((rows, index) => {
    const previous = series[index - 1]?.at(-1)?.date;
    const next = series[index + 1]?.[0]?.date;
    const balances = points.filter(
      (point) =>
        (!previous || point.date >= previous) && (!next || point.date < next),
    );
    return windowsForSeries(repository, balances, rows);
  });
}
