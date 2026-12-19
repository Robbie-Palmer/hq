import { normaliseDate } from "./pastedHistory";

function checkDate(date: string) {
  if (normaliseDate(date) !== date) throw new Error("Expected a valid ISO calendar date");
}

/** Index one series once. Return the original observation, including its date. */
export function asOf<T extends { date: string }>(series: readonly T[]) {
  const sorted = series.toSorted((a, b) => a.date.localeCompare(b.date));
  for (const [i, row] of sorted.entries()) {
    checkDate(row.date);
    if (i && sorted[i - 1]?.date === row.date) throw new Error("Duplicate date " + row.date);
  }
  return (
    date: string,
    { exact = true, maxAgeDays }: { exact?: boolean; maxAgeDays?: number } = {},
  ): T | undefined => {
    checkDate(date);
    checkAge(maxAgeDays);
    let lo = 0,
      hi = sorted.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const current = sorted[mid]?.date;
      if (current && (current < date || (exact && current === date))) lo = mid + 1;
      else hi = mid;
    }
    const candidate = sorted[lo - 1];
    if (maxAgeDays !== undefined) {
      if (candidate && Date.parse(date) - Date.parse(candidate.date) > maxAgeDays * 86400000) return;
    }
    return candidate;
  };
}

function checkAge(days?: number) {
  if (days !== undefined && (!Number.isSafeInteger(days) || days < 0))
    throw new Error("Expected a non-negative maximum age");
}
