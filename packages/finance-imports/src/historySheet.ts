import { normaliseDate, type PastedHistoryResult, parsePastedHistory } from "./pastedHistory";

import { columnLabel, type Sheet, withTableRanges } from "./sheetRanges";
export type HistoryLayout = {
  sheets: Sheet[];
  sheet: number;
  across: boolean;
  start: number;
  header: boolean;
  date: number;
  value: number;
  group: number;
  match: string;
};
export type HistoryReview = {
  fileName: string;
  result: PastedHistoryResult;
  layout?: HistoryLayout;
};

export function text(value: unknown) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (value == null) return "";
  if (typeof value === "object") throw new Error("Expected a plain spreadsheet cell");
  return String(value).trim();
}

function checkedWidth(data: Sheet["data"]) {
  const width = data.reduce((n, r) => Math.max(n, r.length), 0);
  if (width * data.length > 500000) throw new Error("Sheet too large");
  return width;
}

function matrix(sheets: Sheet[], sheet: number, across: boolean) {
  const data = sheets[sheet]?.data ?? [];
  const width = checkedWidth(data);
  return across ? Array.from({ length: width }, (_, i) => data.map((row) => row[i])) : data;
}

export function suggestLayout(sheets: Sheet[], sheet = 0, across?: boolean, start = 0): HistoryLayout {
  const first = sheets[sheet]?.data[start] ?? [];
  const horizontal =
    across ?? sheets[sheet]?.origin?.across ?? first.filter((v) => normaliseDate(text(v))).length >= 2;
  const data = matrix(sheets, sheet, horizontal);
  const heading = (data[start] ?? []).map(text);
  const date = heading.findIndex(
    (v) => normaliseDate(v) || /^(date|month|as of|period end|valuation date|payment date)$/i.test(v),
  );
  const known = heading.findIndex((v) =>
    /^(amount|value|balance|market value|income|net pay|net income|salary after tax (?:&|and) pension|take.home pay)$/i.test(
      v,
    ),
  );
  // An impossible calendar date is still an observation and must reach validation.
  const hasDateCell = heading.some((v) => /^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}$/.test(v));
  const header = !hasDateCell && (date >= 0 || known >= 0 || horizontal);
  const group = header
    ? heading.findIndex(
        (v, i) => i !== Math.max(0, date) && /^(account|account name|person|owner|member)$/i.test(v),
      )
    : -1;
  const width = data.slice(start).reduce((n, r) => Math.max(n, r.length), 0);
  const value = width === 2 ? Number(date !== 1) : known;
  return {
    sheets,
    sheet,
    across: horizontal,
    start,
    header,
    date: Math.max(0, date),
    value,
    group,
    match: "",
  };
}

export function layoutColumns(layout: HistoryLayout) {
  const { sheets, sheet, across, start, header, group } = layout;
  const data = matrix(sheets, sheet, across);
  const rows = data.slice(start + Number(header));
  const width = data.slice(start).reduce((n, r) => Math.max(n, r.length), 0);
  const origin = sheets[sheet]?.origin;
  const labels = Array.from(
    { length: width },
    (_, i) => {
      const column = origin ? columnLabel(i + origin.column) : i + 1;
      const location = across ? "Row " + (i + 1 + (origin?.row ?? 0)) : "Column " + column;
      return `${location} · ${text(data[start]?.[i]) || "—"}`;
    },
  );
  const groups = group < 0 ? [] : Array.from(new Set(rows.map((r) => text(r[group])).filter(Boolean)));
  const headings = Array.from({ length: width }, (_, i) => text(data[start]?.[i]));
  return { rows, labels, groups, headings };
}

export function mapHistory(layout: HistoryLayout, source = layoutColumns(layout)): PastedHistoryResult {
  const { date, value, group, match, start, header } = layout;
  if (value < 0 || date === value || group === date || group === value || (group >= 0 && !match))
    return { rows: [], issues: [] };
  const { rows } = source;
  const headerWidth = layout.sheets[layout.sheet]?.data[start]?.length;
  const lines = rows.map((r) => {
    if (header && !layout.across && headerWidth && r.length > headerWidth) return "invalid";
    if (group >= 0 && text(r[group]) !== match) return "";
    const amount = text(r[value]);
    if (value >= r.length && r.some((v) => text(v))) return "invalid";
    if (!amount) return "";
    if (/[\r\n\t"]/.test(text(r[date]) + amount)) return "invalid";
    return `${text(r[date])}\t${amount}`;
  });
  const result = parsePastedHistory(lines.join("\n"));
  const origin = layout.sheets[layout.sheet]?.origin;
  const offset = (layout.across ? origin?.column : origin?.row) ?? 0;
  for (const issue of result.issues) issue.line += offset + start + Number(header);
  return result;
}

export function reviewSheets(fileName: string, sheets: Sheet[], options?: { checkAllSheets: boolean }) {
  // Browser remapping is synchronous. Node callers can validate each selected sheet on demand.
  if (options?.checkAllSheets) {
    for (const sheet of sheets) checkedWidth(sheet.data);
  }
  const layout = suggestLayout(withTableRanges(sheets));
  return { fileName, layout, result: mapHistory(layout) };
}

/** Apply a reviewed correction to the selected table without mutating the source. */
export function amendCell(
  layout: HistoryLayout,
  rowIndex: number,
  columnIndex: number,
  value: number,
): HistoryLayout {
  const sheet = layout.sheets[layout.sheet];
  const line = rowIndex + layout.start + Number(layout.header);
  const [r, c] = layout.across ? [columnIndex, line] : [line, columnIndex];
  const row = sheet?.data[r];
  if (!sheet || !row || rowIndex < 0 || columnIndex < 0 || c >= row.length || !Number.isFinite(value))
    throw new Error("Invalid correction");
  return {
    ...layout,
    sheets: layout.sheets.with(layout.sheet, { ...sheet, data: sheet.data.with(r, row.with(c, value)) }),
  };
}
