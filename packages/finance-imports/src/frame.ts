import { table } from "arquero";
import { balanceColumns } from "./accountColumns";
import { type HistoryLayout, layoutColumns, text } from "./historySheet";
import { normaliseDate } from "./pastedHistory";
import { columnLabel } from "./sheetRanges";

function cellAddress(layout: HistoryLayout) {
  const { rows } = layoutColumns(layout);
  const offset = layout.start + Number(layout.header);
  const origin = layout.sheets[layout.sheet]?.origin;
  const source = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    if (layout.group >= 0 && text(row[layout.group]) !== layout.match) continue;
    const date = normaliseDate(text(row[layout.date]));
    if (!date) continue;
    if (source.has(date)) throw new Error("Ambiguous source rows for " + date);
    source.set(date, i + offset);
  }
  return (date: string, index: number) => {
    const i = source.get(date);
    if (i === undefined) throw new Error("Missing source date");
    const row = (origin?.row ?? 0) + (layout.across ? index : i);
    const col = (origin?.column ?? 0) + (layout.across ? i : index);
    return columnLabel(col) + (row + 1);
  };
}

/** A tidy observation table. User-supplied headers stay values, never expression
 * names. A stable source index distinguishes two accounts with the same label. */
export function balanceFrame(layout: HistoryLayout, columns = balanceColumns(layout)) {
  const sheet = layout.sheets[layout.sheet];
  if (!sheet) throw new Error("Choose a worksheet");
  const address = cellAddress(layout);
  const data = {
    sheet: [] as string[],
    cell: [] as string[],
    index: [] as number[],
    label: [] as string[],
    date: [] as string[],
    value: [] as number[],
  };
  for (const column of columns) {
    if (column.issues.length)
      throw new Error("Resolve issues in column " + (column.index + 1) + " before analysis");
    for (const { date, value } of column.rows) {
      data.sheet.push(sheet.sheet);
      data.cell.push(address(date, column.index));
      data.index.push(column.index);
      data.label.push(column.label);
      data.date.push(date);
      data.value.push(value);
    }
  }
  return table(data);
}
export { op, table, from } from "arquero";

/** Preserve raw cell values for arbitrary rectangular tables. Pass explicit names
 * for headerless data or to disambiguate duplicate or unsafe headings. */
export function sheetFrame(
  sheet: import("./sheetRanges").Sheet,
  options: { start?: number; header?: boolean; names?: readonly string[] } = {},
) {
  const { start = 0, header = true, names } = options;
  if (!Number.isInteger(start) || start < 0 || start >= sheet.data.length)
    throw new Error("Choose a valid starting row");
  const rows = sheet.data.slice(start + Number(header));
  const labels = names ?? (header ? sheet.data[start]?.map(text) : undefined);
  if (
    !labels?.length ||
    new Set(labels).size !== labels.length ||
    labels.some((k) => !k.trim() || k in Object.prototype)
  )
    throw new Error("Supply distinct, non-empty column names without reserved keys");
  if (rows.some((row) => row.length > labels.length))
    throw new Error("Some rows extend beyond the supplied columns");
  if (rows.length * labels.length > 500_000) throw new Error("Sheet too large");
  return table(new Map(labels.map((key, i) => [key, rows.map((row) => row[i] ?? null)])));
}
