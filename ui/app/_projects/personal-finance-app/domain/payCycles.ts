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

function exactWindows(
  points: NetWorthDataPoint[],
  receipts: IncomeRecord[],
): PayWindow[] {
  const byDate = new Map(points.map((p) => [p.date, p]));
  return receipts.flatMap((row, i) => {
    const prior = receipts[i - 1];
    const opening = prior
      ? byDate.get(prior.date)
      : points.findLast((p) => p.date < row.date);
    const closing = byDate.get(row.date);
    return opening && closing
      ? [
          {
            opening,
            closing,
            receipts: [row],
            monthly: false,
            openingIsPayday: prior != null,
          },
        ]
      : [];
  });
}

const monthIndex = (date: string) =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

// Prefer personal balances. Updating a joint account alone doesn't prove
// that the other person's latest salary is reflected in their cash.
function cashDates(repository: AssetTrackerRepository, member: string) {
  const personal = new Set<string>();
  const shared = new Set<string>();
  for (const [id, account] of repository.accounts) {
    const owner = repository.incomeContext?.ownership[id];
    if (
      account.assetType !== "cash" ||
      !owner ||
      !ownershipShare(owner, member)
    )
      continue;
    (owner.kind === "personal" ? personal : shared).add(id);
  }
  const ids = personal.size ? personal : shared;
  if (!ids.size) return;
  const dates = new Set<string>();
  for (const row of repository.snapshots) {
    if (ids.has(row.accountId)) dates.add(row.date);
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
    if (!close) continue;
    const end = row.date > close ? month + 1 : month;
    const from = cash.get(end - 1);
    const through = cash.get(end);
    if (!from || !through) continue;
    const rows = byMonth.get(end) ?? [];
    rows.push({ ...row, from, through });
    byMonth.set(end, rows);
  }
  return byMonth;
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
  if (members.size === 1) {
    // A joint or investment update on payday alone does not establish
    // that this person's cash balance already includes the receipt.
    const cash = observations.get(receipts[0]?.memberId);
    const eligible = cash
      ? points.filter((point) => cash.has(point.date))
      : points;
    const dates = new Set(eligible.map((point) => point.date));
    if (receipts.every((row) => dates.has(row.date)))
      return exactWindows(eligible, receipts);
  }

  const closes = new Map(points.map((p) => [monthIndex(p.date), p]));
  const byMonth = receiptsByClose(receipts, closes, observations);
  const windows: PayWindow[] = [];
  for (const [month, closing] of closes) {
    const opening = closes.get(month - 1);
    const payments = byMonth.get(month);
    if (
      !opening ||
      !payments ||
      new Set(payments.map(payer)).size !== members.size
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
