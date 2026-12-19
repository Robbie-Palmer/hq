import { parseDelimitedText } from "./delimitedText";
import { format, isValid, parse } from "date-fns";

export type PastedHistoryRow = {
  /** Calendar date; each pasted series accepts at most one row per day. */
  date: string;
  value: number;
};

export type PastedHistoryIssue = {
  line: number;
  message: string;
  /** Original pasted row, retained so the UI can show what failed. */
  source?: string;
};

export type PastedHistoryResult = {
  rows: PastedHistoryRow[];
  issues: PastedHistoryIssue[];
};

export type ContributionHistoryFormat = "cumulative" | "changes";

const HEADER_DATE = /^(date|month)$/i;
const HEADER_VALUE =
  /^(value|market value|current value|balance|amount|income|earnings|deposits?\/withdrawals?|deposit|withdrawal|flow)$/i;
const MAX_PASTED_HISTORY_CHARACTERS = 1_000_000;

type ParsedHistoryLine =
  | { issue: PastedHistoryIssue }
  | { line: number; row: PastedHistoryRow; source: string }
  | null;

export function normaliseDate(raw: string): string | null {
  const value = raw.trim();
  const yearFirst = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  const dayFirst = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(value);
  const match = yearFirst ?? dayFirst;
  if (match == null) return null;

  const [, first, second, third] = match;
  const year = yearFirst ? first : third;
  const month = second;
  const day = yearFirst ? third : first;
  if (year == null || month == null || day == null) return null;

  const canonical = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsed = parse(canonical, "yyyy-MM-dd", new Date(2000, 0, 1));
  return isValid(parsed) && format(parsed, "yyyy-MM-dd") === canonical ? canonical : null;
}

function parseAmount(rawFields: string[]): number | null {
  // Joining trailing fields also accepts an unquoted thousands separator,
  // e.g. 2024-01-31,£1,234.56 copied from a simple CSV export.
  const normalised = rawFields
    .join(",")
    .trim()
    .replace(/[\p{Sc}\s]/gu, "");
  if (normalised.includes(",") && !/^[+\-(]?\d{1,3}(,\d{3})+(\.\d+)?\)?$/.test(normalised)) return null;
  const decimal = normalised.replaceAll(",", "");
  const parenthesised = decimal.startsWith("(") && decimal.endsWith(")");
  const cleaned = decimal.replace(/^\((.*)\)$/, "$1");
  if (cleaned === "") return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return parenthesised ? -value : value;
}

function isHistoryHeader(fields: readonly string[]): boolean {
  return fields.length >= 2 && HEADER_DATE.test(fields[0] ?? "") && HEADER_VALUE.test(fields[1] ?? "");
}

function historyIssue(line: number, message: string, source: string): ParsedHistoryLine {
  return { issue: { line, message, source } };
}

function parseHistoryLine(rawLine: string, line: number): ParsedHistoryLine {
  if (rawLine.trim() === "") return null;

  let fields: string[];
  try {
    // A mapped spreadsheet row already contains two plain tab-separated cells.
    const delimiter = rawLine.includes("\t") ? "\t" : ",";
    const cells = rawLine.includes('"')
      ? (parseDelimitedText(rawLine)[0] ?? [])
      : rawLine.split(delimiter);
    fields = cells.map((field) => field.trim());
  } catch {
    return historyIssue(line, "Check the quoted fields", rawLine);
  }
  if (isHistoryHeader(fields)) return null;
  if (fields.length < 2) {
    return historyIssue(line, "Expected two columns: date and value", rawLine);
  }

  const date = normaliseDate(fields[0] ?? "");
  if (date == null) {
    return historyIssue(line, "Use YYYY-MM-DD or DD/MM/YYYY (leading zeroes are optional)", rawLine);
  }

  if (
    fields.length > 2 &&
    (rawLine.includes("\t") ||
      !/^[\p{Sc}(+\- ]*\d{1,3}(,\d{3})+(\.\d+)?\)?$/u.test(fields.slice(1).join(",")))
  ) {
    return historyIssue(line, "Select just one value column or use Import spreadsheet", rawLine);
  }
  const value = parseAmount(fields.slice(1));
  if (value == null) {
    return historyIssue(line, "Value must be a valid number", rawLine);
  }
  return { line, row: { date, value }, source: rawLine };
}

function appendHistoryLine(
  parsed: ParsedHistoryLine,
  result: PastedHistoryResult,
  seenDates: Set<string>,
): void {
  if (parsed == null) return;
  if ("issue" in parsed) {
    result.issues.push(parsed.issue);
    return;
  }
  if (seenDates.has(parsed.row.date)) {
    result.issues.push({
      line: parsed.line,
      message: `Duplicate date ${parsed.row.date}`,
      source: parsed.source,
    });
    return;
  }
  seenDates.add(parsed.row.date);
  result.rows.push(parsed.row);
}

/**
 * Parses two-column spreadsheet history. CSV and tab-separated clipboard data
 * are accepted, with an optional header. Dates are normalised to ISO and all
 * issues are returned together so the UI can reject the import atomically.
 */
export function parsePastedHistory(input: string): PastedHistoryResult {
  if (input.length > MAX_PASTED_HISTORY_CHARACTERS) {
    return {
      rows: [],
      issues: [
        {
          line: 1,
          message: "Paste is too large (maximum 1,000,000 characters)",
        },
      ],
    };
  }

  const result: PastedHistoryResult = { rows: [], issues: [] };
  const seenDates = new Set<string>();

  for (const [index, rawLine] of input.split(/\r?\n/).entries()) {
    appendHistoryLine(parseHistoryLine(rawLine, index + 1), result, seenDates);
  }

  return {
    rows: result.rows.toSorted((a, b) => a.date.localeCompare(b.date)),
    issues: result.issues,
  };
}

/**
 * Converts cumulative net-contribution observations into the actual external
 * money movements used by return and gain/loss calculations. Unchanged totals
 * are observations, not transactions, so they intentionally produce no row.
 */
export function toCapitalFlowRows(
  rows: readonly PastedHistoryRow[],
  format: ContributionHistoryFormat,
): PastedHistoryRow[] {
  const sorted = rows.toSorted((a, b) => a.date.localeCompare(b.date));
  if (format === "changes") return sorted;

  const flows: PastedHistoryRow[] = [];
  let previousTotal = 0;
  for (const row of sorted) {
    const change = row.value - previousTotal;
    previousTotal = row.value;
    if (change !== 0) flows.push({ date: row.date, value: change });
  }
  return flows;
}
