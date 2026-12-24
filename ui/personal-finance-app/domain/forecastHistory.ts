import { differenceInCalendarDays, parseISO } from "date-fns";
import { scaleAmount, sumAmounts } from "finance-money";
import type {
  AdoptedBalanceReconciliation,
  AdoptedDecisionForecastRecord,
  AdoptedForecastReconciliation,
} from "./decisionRecord";

// A checkpoint may occur in several reviews. Pair it with the last forecast
// adopted before that date, and only if the observation is on the same day.
export function reviewAccuracy(
  data: { date: string; values: Record<string, number> }[],
  lines: { id: string; adopted: string }[],
) {
  const errors = data.flatMap(({ date, values }) => {
    const latest = lines.findLast(
      (l) => l.adopted < date && values[l.id] != null,
    );
    const expected = latest && values[latest.id];
    return expected == null || values.observed == null
      ? []
      : [values.observed - expected];
  });
  const below = errors.filter((e) => e < -0.005).length;
  const above = errors.filter((e) => e > 0.005).length;
  return {
    count: errors.length,
    below,
    above,
    mean: errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : 0,
  };
}

export function orderedForecasts(
  forecasts: readonly AdoptedDecisionForecastRecord[],
) {
  return forecasts.toSorted(
    (a, b) => Date.parse(a.adoptedAt) - Date.parse(b.adoptedAt),
  );
}

export function forecastHistory(
  forecasts: readonly AdoptedDecisionForecastRecord[],
  accountId: string,
  reconcile: (
    forecast: AdoptedDecisionForecastRecord,
  ) => AdoptedForecastReconciliation,
  today?: string,
) {
  const ordered = orderedForecasts(forecasts);
  const latest = ordered
    .flatMap((f) => f.balanceCheckpoints.flatMap((c) => c.accounts))
    .findLast((a) => a.accountId === accountId);
  if (!latest) return null;
  const rows = new Map<string, Record<string, number>>();
  const row = (date: string) => {
    const point = rows.get(date) ?? {};
    rows.set(date, point);
    return point;
  };
  const due = new Set<string>();
  let review: AdoptedBalanceReconciliation[] = [];
  const lines = ordered.flatMap((forecast, i) => {
    const id = `forecast${i}`;
    const observations = reconcile(forecast).balances.filter(
      (a) => a.accountId === accountId && a.currency === latest.currency,
    );
    if (!observations.length) return [];
    review = observations;
    for (const observation of observations) {
      row(observation.checkpointDate)[id] = observation.expectedBalance;
      // Reconciliation may find a later observation. Plot it only on the
      // actual date and keep the missed checkpoint unobserved.
      if (
        observation.checkpointDate > forecast.adoptedAt.slice(0, 10) &&
        (!today || observation.checkpointDate < today)
      )
        due.add(observation.checkpointDate);
      if (
        observation.observedAt &&
        (!today || observation.observedAt <= today) &&
        observation.observedBalance != null
      )
        row(observation.observedAt).observed = observation.observedBalance;
    }
    return [
      {
        id,
        title: forecast.title,
        adopted: forecast.adoptedAt.slice(0, 10),
        version: forecast.calculationVersion,
      },
    ];
  });
  const data = Array.from(rows)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, values]) => ({ date, values }));
  const missing = data.filter(
    ({ date, values }) => due.has(date) && values.observed == null,
  ).length;
  return { data, lines, missing, currency: latest.currency, review };
}

// An account's next available valuation can be drawn on its actual date,
// but never add it to a total for an earlier checkpoint.
export function latestPosition({ balances }: AdoptedForecastReconciliation) {
  const latest = balances
    .filter((b) => b.observedAt != null)
    .map((b) => b.checkpointDate)
    .sort((a, b) => a.localeCompare(b))
    .at(-1);
  if (!latest) return null;
  const all = balances.filter((b) => b.checkpointDate === latest);
  const missing = all.filter(
    (b) => b.variance == null || b.observedAt !== latest,
  );
  const comparable = all.filter(
    (b) => b.variance != null && b.observedAt === latest,
  );
  const complete =
    !missing.length && new Set(all.map((b) => b.currency)).size === 1;
  const largest = comparable.toSorted(
    (a, b) => Math.abs(b.variance ?? 0) - Math.abs(a.variance ?? 0),
  )[0];
  return {
    date: latest,
    missing,
    largest,
    accountCount: all.length,
    observedCount: comparable.length,
    variance: complete
      ? sumAmounts(...comparable.map((b) => b.variance ?? 0))
      : null,
  };
}

// Compare changes in forecast errors, not their levels. A one-off missing
// deposit can leave the same error every month without any recurring drift.
export function cashReview(
  review: AdoptedBalanceReconciliation[],
  today: string,
) {
  const dates = review.toSorted((a, b) =>
    a.checkpointDate.localeCompare(b.checkpointDate),
  );
  const future = dates.find((b) => b.checkpointDate > today);
  const past = dates.filter((b) => b.checkpointDate <= today);
  const last = past.at(-1);
  const next = future?.checkpointDate;
  if (!last || last.cashResidual == null || last.observedBalance == null)
    return { next };
  if (
    differenceInCalendarDays(parseISO(today), parseISO(last.checkpointDate)) >
    62
  )
    return { next };
  const samples = recentChecks(last, past);
  const first = samples[0];
  if (!first || samples.length < 4 || elapsed(first, last) < 84)
    return { next };
  const rates = samples.slice(1).map((b, i) => {
    const previous = samples[i];
    if (!previous || previous.cashResidual == null || b.cashResidual == null)
      return 0;
    return (
      (sumAmounts(b.cashResidual, -previous.cashResidual) * 365.25) /
      12 /
      elapsed(previous, b)
    );
  });
  if (!rates.every((r) => r >= 1) && !rates.every((r) => r <= -1))
    return { next };
  const monthly = Math.round(rates.toSorted((a, b) => a - b)[1] ?? 0);
  let preview:
    | { expected: number; rebased: number; adjusted: number }
    | undefined;
  if (future && elapsed(last, future) <= 62) {
    const expected = future.expectedBalance;
    const rebased = sumAmounts(
      last.observedBalance,
      expected,
      -last.expectedBalance,
    );
    const months = (elapsed(last, future) * 12) / 365.25;
    preview = {
      expected,
      rebased,
      adjusted: sumAmounts(rebased, scaleAmount(monthly, months)),
    };
  }
  return {
    next,
    suggestion: {
      monthly,
      from: first.checkpointDate,
      through: last.checkpointDate,
      preview,
    },
  };
}
function elapsed(
  a: AdoptedBalanceReconciliation,
  b: AdoptedBalanceReconciliation,
) {
  return differenceInCalendarDays(
    parseISO(b.checkpointDate),
    parseISO(a.checkpointDate),
  );
}

function recentChecks(
  last: AdoptedBalanceReconciliation,
  past: AdoptedBalanceReconciliation[],
) {
  const samples = [last];
  for (const b of past.slice(0, -1).reverse()) {
    const later = samples[0];
    if (!later || b.cashResidual == null) break;
    const days = elapsed(b, later);
    if (days > 62) break;
    if (days >= 21) samples.unshift(b);
    if (samples.length === 4) break;
  }
  return samples;
}
