import {
  addMonths,
  differenceInCalendarDays,
  endOfMonth,
  format,
  parseISO,
  startOfMonth,
  subMonths,
} from "date-fns";
import { sumAmounts } from "finance-money";
import type { ExpectedReturnChange } from "./account";
import type { BalanceSnapshotView } from "./assetTrackerViews";

export type HistoricalMortgagePayment = {
  startDate: string;
  endDate: string;
  amount: number;
};

type RecordedMortgagePayment = { date: string; amount: number };

export function recordedMortgagePaymentsByDate(
  payments: readonly RecordedMortgagePayment[],
): RecordedMortgagePayment[] {
  const amountByDate = new Map<string, number>();
  for (const { date, amount } of payments) {
    amountByDate.set(date, sumAmounts(amountByDate.get(date) ?? 0, amount));
  }
  return [...amountByDate]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amount]) => ({ date, amount }));
}

export function estimateMortgageRateChangeImpact({
  balanceHistory,
  previousRate,
  change,
  recordedPayments,
  regularPayments,
}: Readonly<{
  balanceHistory: readonly BalanceSnapshotView[];
  previousRate: number;
  change: ExpectedReturnChange;
  recordedPayments: readonly RecordedMortgagePayment[];
  regularPayments: readonly HistoricalMortgagePayment[];
}>) {
  const snapshot = balanceHistory
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .findLast(({ date }) => date <= change.date);
  if (!snapshot) return null;

  const effectiveDate = parseISO(change.date);
  const earlier = format(
    startOfMonth(subMonths(effectiveDate, 1)),
    "yyyy-MM-dd",
  );
  const later = format(endOfMonth(addMonths(effectiveDate, 1)), "yyyy-MM-dd");
  const payments = recordedMortgagePaymentsByDate(recordedPayments);
  const lastRecorded = payments.findLast(
    ({ date }) => date >= earlier && date < change.date,
  );
  const firstRecorded = payments.find(
    ({ date }) => date >= change.date && date <= later,
  );
  const regular = regularPayments
    .toSorted((a, b) => a.startDate.localeCompare(b.startDate))
    .findLast(
      ({ startDate, endDate }) => startDate < change.date && endDate >= earlier,
    );
  const balance = Math.abs(snapshot.balance);
  return {
    balance,
    balanceDate: snapshot.date,
    before: {
      rate: previousRate,
      interest: (balance * previousRate) / 12,
      payment: lastRecorded?.amount ?? regular?.amount,
      paymentDate: lastRecorded?.date,
    },
    after: {
      rate: change.rate,
      interest: (balance * change.rate) / 12,
      payment: firstRecorded?.amount,
      paymentDate: firstRecorded?.date,
    },
  };
}

type MortgagePaymentEstimate = {
  date: string;
  reduction?: number;
  interest?: number;
  payment?: number;
  openingRate?: number;
  closingRate?: number;
  carriesBalance: boolean;
  recorded: boolean;
};

function daysBetween(from: string, to: string) {
  return differenceInCalendarDays(parseISO(to), parseISO(from));
}

function balanceOn(
  snapshots: readonly BalanceSnapshotView[],
  date: string,
): number {
  const opening = snapshots.findLast((snapshot) => snapshot.date <= date);
  if (!opening) throw new Error("Mortgage estimate precedes the first balance");
  const closing = snapshots.find((snapshot) => snapshot.date > date);
  if (!closing) return Math.abs(opening.balance);
  const elapsed =
    daysBetween(opening.date, date) / daysBetween(opening.date, closing.date);
  return (
    Math.abs(opening.balance) +
    (Math.abs(closing.balance) - Math.abs(opening.balance)) * elapsed
  );
}

/** Estimate interest in each interval with a constant rate and linear balance. */
function estimateInterest(
  snapshots: readonly BalanceSnapshotView[],
  rates: readonly ExpectedReturnChange[],
  start: string,
  end: string,
) {
  const boundaries = [
    ...new Set([
      ...snapshots.map(({ date }) => date),
      ...rates.map(({ date }) => date),
    ]),
  ]
    .filter((date) => date > start && date < end)
    .sort((a, b) => a.localeCompare(b));
  let previous = start;
  let interest = 0;
  for (const date of [...boundaries, end]) {
    const rate = rates.findLast(
      ({ date: effectiveFrom }) => effectiveFrom <= previous,
    )?.rate;
    if (rate == null) return undefined;
    const averageBalance =
      (balanceOn(snapshots, previous) + balanceOn(snapshots, date)) / 2;
    interest += (averageBalance * rate * daysBetween(previous, date)) / 365;
    previous = date;
  }
  return interest;
}

function regularPayment(
  payments: readonly HistoricalMortgagePayment[],
  first: string,
  start: string,
  end: string,
) {
  // A bridge period or a partial first month may have a different payment.
  if (start < first) return undefined;
  const matches = payments.filter(
    (payment) => payment.startDate <= start && payment.endDate >= end,
  );
  return matches.length === 1 ? matches[0]?.amount : undefined;
}

function principalForPeriod(
  snapshots: readonly BalanceSnapshotView[],
  start: string,
  end: string,
  latest: string,
  payment: number | undefined,
  interest: number | undefined,
) {
  if (payment != null) return interest == null ? undefined : payment - interest;
  return end <= latest
    ? Math.max(0, balanceOn(snapshots, start) - balanceOn(snapshots, end))
    : undefined;
}

export function estimateMortgagePaymentHistory(
  balanceHistory: readonly BalanceSnapshotView[],
  rateHistory: readonly ExpectedReturnChange[],
  firstForecastDate: string | undefined,
  payments: readonly HistoricalMortgagePayment[] = [],
  recordedPayments: readonly RecordedMortgagePayment[] = [],
): MortgagePaymentEstimate[] {
  const snapshots = balanceHistory.toSorted((a, b) =>
    a.date.localeCompare(b.date),
  );
  const first = snapshots[0];
  const latest = snapshots.at(-1);
  const rates = rateHistory.toSorted((a, b) => a.date.localeCompare(b.date));
  // Several transactions on one date settle the same interest period.
  const recorded = recordedMortgagePaymentsByDate(recordedPayments);
  const recordedMonths = new Set(recorded.map(({ date }) => date.slice(0, 7)));
  const actuals = recorded.map(
    ({ date, amount: payment }, index): MortgagePaymentEstimate => {
      const oneMonthBefore = format(subMonths(parseISO(date), 1), "yyyy-MM-dd");
      const previous = recorded[index - 1]?.date;
      const start =
        previous && previous.slice(0, 7) >= oneMonthBefore.slice(0, 7)
          ? previous
          : oneMonthBefore;
      const estimated =
        first && start >= first.date
          ? estimateInterest(snapshots, rates, start, date)
          : undefined;
      const interest =
        estimated == null
          ? undefined
          : Math.max(0, Math.min(payment, estimated));
      return {
        date,
        payment,
        interest,
        reduction: interest == null ? undefined : payment - interest,
        openingRate: rates.findLast((rate) => rate.date <= start)?.rate,
        closingRate: rates.findLast((rate) => rate.date < date)?.rate,
        carriesBalance: latest != null && date > latest.date,
        recorded: true,
      };
    },
  );
  if (!first || !latest || !firstForecastDate) return actuals;
  const firstForecast = parseISO(firstForecastDate);
  const periods: MortgagePaymentEstimate[] = [];
  for (let offset = 1; ; offset += 1) {
    const end = format(subMonths(firstForecast, offset), "yyyy-MM-dd");
    if (end <= first.date) break;
    if (recordedMonths.has(end.slice(0, 7))) continue;
    const periodStart = format(
      subMonths(firstForecast, offset + 1),
      "yyyy-MM-dd",
    );
    const start = periodStart > first.date ? periodStart : first.date;
    const payment = regularPayment(payments, first.date, periodStart, end);
    const estimatedInterest = estimateInterest(snapshots, rates, start, end);
    const interest =
      payment != null && estimatedInterest != null
        ? Math.max(0, Math.min(payment, estimatedInterest))
        : estimatedInterest;
    const reduction = principalForPeriod(
      snapshots,
      start,
      end,
      latest.date,
      payment,
      interest,
    );
    const openingRate = rates.findLast(({ date }) => date <= start)?.rate;
    const closingRate = rates.findLast(({ date }) => date < end)?.rate;
    periods.push({
      date: end,
      reduction,
      interest,
      payment,
      openingRate,
      closingRate,
      carriesBalance: end > latest.date,
      recorded: false,
    });
  }
  return [...periods, ...actuals].sort((a, b) => a.date.localeCompare(b.date));
}
