export function distributePayPence(totalPence: number, periods: number): number[] {
  const base = Math.floor(totalPence / periods);
  const remainder = totalPence - base * periods;
  return Array.from(
    { length: periods },
    (_, index) => base + (index < remainder ? 1 : 0),
  );
}

export function ukTaxYearForDate(date: string): string {
  const year = Number(date.slice(0, 4));
  const startYear = date.slice(5, 10) < "04-06" ? year - 1 : year;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

export function taxYearStart(taxYear: string): number | null {
  const match = /^(\d{4})-(\d{2})$/.exec(taxYear);
  if (match == null) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return (start + 1) % 100 === end ? start : null;
}
