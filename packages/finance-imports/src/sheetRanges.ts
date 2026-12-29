import { normaliseDate } from "./pastedHistory";

export type Sheet = {
  sheet: string;
  data: unknown[][];
  origin?: { row: number; column: number; across: boolean; adjacent?: boolean };
  wholeSheet?: boolean;
  groupedAmounts?: boolean;
};
const isHeader = (v: unknown) =>
  typeof v === "string" && /^(date|as of|month|valuation date|payment date)$/i.test(v.trim());
const isDate = (v: unknown) => v instanceof Date || (typeof v === "string" && !!normaliseDate(v));
const blank = (v: unknown) => v == null || (typeof v === "string" && !v.trim());

export function columnLabel(n: number): string {
  return (n >= 26 ? columnLabel(Math.floor(n / 26) - 1) : "") + String.fromCodePoint(65 + (n % 26));
}

// Find rectangular tables by their own date axis. Stop at a spacer or the
// next table, retaining invalid rows inside the range for review.
function block(sheet: Sheet, row: number, column: number, across: boolean) {
  const at = (i: number, j: number) => sheet.data[row + (across ? j : i)]?.[column + (across ? i : j)];
  let width = 1;
  while (!blank(at(0, width)) && !isHeader(at(0, width))) width++;
  if (width < 2) return;
  let height = 1;
  const spacer = (i: number) => {
    for (let j = 0; j < width; j++) {
      if (!blank(at(i, j))) return false;
    }
    return true;
  };
  while (!isHeader(at(height, 0)) && !spacer(height)) {
    height++;
    if (height * width > 500_000) return;
  }
  if (height < 2) return;
  const lastColumn = column + (across ? height : width) - 1;
  const lastRow = row + (across ? width : height);
  const address = `${columnLabel(column)}${row + 1}:${columnLabel(lastColumn)}${lastRow}`;
  const data = sheet.data.slice(row, lastRow).map((r) => r.slice(column, lastColumn + 1));
  return {
    sheet: `${sheet.sheet} · ${address} · ${String(at(0, 1))}`,
    data,
    origin: { row, column, across, adjacent: !blank(at(0, -1)) },
  };
}

function tableAt(sheet: Sheet, r: number, c: number, value: unknown) {
  if (!isHeader(value)) return;
  const across = isDate(sheet.data[r]?.[c + 1]);
  if (!across && !isDate(sheet.data[r + 1]?.[c])) return;
  return block(sheet, r, c, across);
}
function tables(sheet: Sheet) {
  const ranges: Sheet[] = [];
  let budget = 500_000;
  for (const [r, row] of sheet.data.entries()) {
    for (const [c, value] of row.entries()) {
      if (--budget < 0 || ranges.length >= 100) return [];
      const range = tableAt(sheet, r, c, value);
      if (range) {
        budget -= range.data.length * (range.data[0]?.length ?? 0);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

export function withTableRanges(sheets: Sheet[]) {
  return sheets.flatMap((sheet) => {
    const ranges = tables(sheet);
    return ranges.length > 1
      ? [...ranges, { ...sheet, wholeSheet: true, sheet: `${sheet.sheet} · Whole sheet` }]
      : [sheet];
  });
}
