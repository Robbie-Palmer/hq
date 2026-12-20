import { Decimal, minorUnits, settle } from "finance-money";
import { asOf } from "./asOf";
import { parseDelimitedText } from "./delimitedText";
import { type HistoryLayout, layoutColumns, mapHistory, suggestLayout, text } from "./historySheet";
import { normaliseDate, type PastedHistoryRow } from "./pastedHistory";

export type BalanceImport = {
  accountId: string;
  date: string;
  balance: number;
}[];
export type Destination = {
  id: string;
  name: string;
  createdAt: string;
  closedAt?: string;
  snapshots: readonly { date: string; balance: number }[];
  canReplace?: (date: string) => boolean;
};
const calculated =
  /^(total\b|sub.?total\b|increase$|%|max(?:imum)? deposit$|expenditure$|spending$|salary\b|take.home pay$|net (?:worth|pay)$|income$)/i;

export function balanceColumns(layout: HistoryLayout) {
  const source = layoutColumns(layout);
  const { headings } = source;
  if (headings.length > 256) return [];
  return headings.flatMap((header, index) => {
    if (index === layout.date || index === layout.group) return [];
    const name = layout.header ? header.trim() : "";
    if (
      calculated.test(name) ||
      (layout.header && !name && source.rows.every((row) => !text(row[index])))
    )
      return [];
    const { rows, issues } = mapHistory({ ...layout, value: index }, source);
    const label = name || `${layout.across ? "Row" : "Column"} ${index + 1}`;
    return [{ label, index, rows, issues }];
  });
}
type Column = ReturnType<typeof balanceColumns>[number];

export function suggestAccounts(columns: Column[], accounts: Destination[]) {
  const choices: Record<number, string> = {};
  for (const { label, index, rows, issues } of columns) {
    if (!rows.length || issues.length || /\b(joint|shared|owed)\b/i.test(label)) continue;
    const matches = accounts.filter((a) => a.name.trim().toLowerCase() === label.toLowerCase());
    if (matches.length === 1 && matches[0]) choices[index] = matches[0].id;
  }
  return choices;
}

export type BalanceShare = (accountId: string, date: string) => number | undefined;

function reviewedBalance(account: Destination, row: PastedHistoryRow, shareFor?: BalanceShare) {
  if (!shareFor) return row.value;
  const share = shareFor(account.id, row.date);
  if (share === 0) {
    return { error: `The selected member has no share of ${account.name} on ${row.date}.` };
  }
  if (!share) return { error: `Choose whose share is recorded for ${account.name}.` };
  return wholeBalance(row.value, share);
}

function appendBalances(
  col: Column,
  account: Destination,
  balances: BalanceImport,
  errors: string[],
  shareFor?: BalanceShare,
) {
  let corrections = 0;
  const prior = new Map(account.snapshots.map((r) => [r.date, r.balance]));
  for (const row of col.rows) {
    const { date } = row;
    if (date < account.createdAt || (account.closedAt && date > account.closedAt)) {
      errors.push(`${account.name} was not open on ${date}.`);
      break;
    }
    const balance = reviewedBalance(account, row, shareFor);
    if (typeof balance !== "number") {
      errors.push(balance.error);
      break;
    }
    const existing = prior.get(date);
    if (existing === balance) continue;
    if (existing !== undefined && account.canReplace?.(date) === false) {
      errors.push(`${account.name} has different ownership on ${date}. Check the account history before importing.`);
      break;
    }
    if (existing !== undefined) corrections++;
    balances.push({ accountId: account.id, date, balance });
  }
  return corrections;
}

export function wholeBalance(value: number, share: number) {
  if (!Number.isFinite(share) || share <= 0 || share > 1) throw new Error("Choose a valid account share");
  return settle(new Decimal(value).div(share));
}

export function reviewBalances(
  columns: Column[],
  choices: Record<number, string>,
  accounts: Destination[],
  shares?: Record<string, number> | BalanceShare,
) {
  const shareFor = typeof shares === "function" || !shares ? shares : (id: string) => shares[id];
  const balances: BalanceImport = [];
  const errors: string[] = [];
  const used = new Set<string>();
  let corrections = 0;
  for (const col of columns) {
    const account = accounts.find((a) => a.id === choices[col.index]);
    if (!account) continue;
    if (used.has(account.id)) errors.push(`Map ${account.name} only once.`);
    used.add(account.id);
    if (col.issues.length || !col.rows.length) errors.push(`Check ${col.label} before importing.`);
    corrections += appendBalances(col, account, balances, errors, shareFor);
  }
  return { balances, corrections, errors, accounts: used.size };
}

function series(layout: HistoryLayout, pattern: RegExp) {
  const { headings } = layoutColumns(layout);
  const value = headings.findIndex((label) => pattern.test(label));
  if (value < 0) return;
  const result = mapHistory({ ...layout, value });
  if (result.issues.length || !result.rows.length) return;
  return result.rows;
}

export function pastedPaydays(source: string) {
  return suggestLayout([{ sheet: "Pay", data: parseDelimitedText(source) }]);
}

/** Reconcile a cash drop against the stated expenditure, preserving every source date.
 * This is a check only. Deposits, transfers and missing observations can also move cash. */
export function previewPaydays(balances: HistoryLayout, paydays: HistoryLayout) {
  const cash = series(balances, /^total cash$/i);
  const pay = series(paydays, /^(salary after tax (?:&|and) pension|take.home pay|net pay|net income)$/i);
  const spent = series(paydays, /^(expenditure|spending)$/i);
  if (!cash || !pay || !spent) return;
  const reported = new Map(spent.map((row) => [row.date, row.value]));
  return comparePaydays(cash, pay, reported);
}

function comparePaydays(cash: PastedHistoryRow[], pay: PastedHistoryRow[], reported: Map<string, number>) {
  const lookup = asOf(cash);
  return pay.map(({ date, value }, i) => {
    const before = lookup(date, { exact: false });
    const previous = before && lookup(before.date, { exact: false });
    const expenditure = reported.get(date);
    if (!previous || !before || expenditure == null || previous.date < (pay[i - 1]?.date ?? ""))
      return { date, value, expenditure };
    const delta = minorUnits(previous.value) - minorUnits(before.value);
    return {
      date,
      value,
      expenditure,
      from: previous.date,
      to: before.date,
      delta: delta / 100,
      matched: delta === minorUnits(expenditure),
    };
  });
}

// Check the source values before ownership conversion. A blank is not a zero.
// Only suggest a repair when exactly one cell is malformed and every other
// component of the reported total is present.
export function checkSheetTotals(layout: HistoryLayout, columns: Column[]) {
  const source = layoutColumns(layout);
  const total = source.headings.findIndex((h) => /^(total|net worth)$/i.test(h));
  if (!layout.header || total < 0 || layout.group >= 0 || !columns.length) return;
  if (columns.some((c) => c.issues.some((i) => i.message.includes("Duplicate")))) return;
  const components = columns.map((c) => ({
    label: c.label,
    index: c.index,
    values: new Map(c.rows.map((row) => [row.date, minorUnits(row.value)])),
  }));
  const reported = mapHistory({ ...layout, value: total }, source);
  if (!reported.rows.length || reported.issues.length) return;
  // A total beside two adjacent date axes can include both tables. Do not
  // infer a correction when the extent of the total is ambiguous.
  if (layout.sheets[layout.sheet]?.origin?.adjacent && columns.length === 1) {
    return { matched: 0, skipped: reported.rows.length, differences: [], ambiguous: true };
  }
  return compareTotals(source.rows, layout.date, reported.rows, components);
}
function compareTotals(
  rows: unknown[][],
  dateColumn: number,
  reported: PastedHistoryRow[],
  components: { index: number; label: string; values: Map<string, number> }[],
) {
  const rawByDate = new Map(rows.map((r, i) => [normaliseDate(text(r[dateColumn])), i]));
  const differences = [];
  let matched = 0;
  for (const { date, value } of reported) {
    const missing = components.filter((c) => !c.values.has(date));
    const sum = components.reduce((n, c) => n + (c.values.get(date) ?? 0), 0);
    const difference = minorUnits(value) - sum;
    if (!missing.length && difference === 0) {
      matched++;
      continue;
    }
    const row = rawByDate.get(date);
    const column = missing.length === 1 ? missing[0] : undefined;
    const raw = row != null && column ? text(rows[row]?.[column.index]) : "";
    if (missing.length && !raw) continue;
    differences.push({
      date,
      difference: difference / 100,
      raw,
      column: column?.label,
      row,
      index: column?.index,
    });
  }
  return {
    matched,
    ambiguous: false,
    differences,
    skipped: reported.length - matched - differences.length,
  };
}
