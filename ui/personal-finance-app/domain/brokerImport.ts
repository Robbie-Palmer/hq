import { parseDelimitedText } from "finance-imports";
import { Decimal, minorUnits } from "finance-money";
import { computeLinkedModifiedDietz } from "finance-portfolio/returns";
import {
  type BrokerEntry,
  brokerEntry,
  reconstructHolding,
} from "finance-tax-rules/share-ledger";
import {
  type FundScenario,
  fundLinkIssue,
} from "personal-finance-contracts/planner-drafts";

type Grid = readonly (readonly unknown[])[];
const key = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const kinds: Record<string, string> = {
  purchase: "buy",
  sale: "sell",
  accumulationdistribution: "accumulation",
  reinvestedincome: "accumulation",
  balance: "statement",
  holding: "statement",
  openingbalance: "opening",
};
function dateOf(v: unknown) {
  if (v instanceof Date) {
    const year = v.getFullYear();
    const month = String(v.getMonth() + 1).padStart(2, "0");
    const day = String(v.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return String(v)
    .trim()
    .replace(
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/,
      (_, d, m, y) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`,
    );
}
function decimal(v: unknown, money = false) {
  const value = String(v ?? "").trim();
  const s = (money ? value.replace(/^£\s*/, "") : value) || "0";
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
    throw new Error("Use positive numbers in GBP and units.");
  const n = new Decimal(s.replaceAll(",", ""));
  if (n.decimalPlaces() > (money ? 2 : 12))
    throw new Error("Too many decimal places.");
  return n;
}
function columns(row: readonly unknown[]) {
  const header = row.map(key);
  const at = (...names: string[]) => header.findIndex((v) => names.includes(v));
  return {
    date: at("date", "tradedate", "distributiondate", "statementdate"),
    kind: at("type", "kind", "transactiontype", "action"),
    ref: at("reference", "ref", "dealreference", "transactionid"),
    isin: at("isin"),
    units: at("units", "shares", "quantity", "numberofunits"),
    amount: at(
      "amount",
      "grossamount",
      "amountgbp",
      "grossamountgbp",
      "marketvalue",
      "grossincome",
    ),
    fees: at("fees", "feesgbp", "commission", "dealingfees"),
    currency: at("currency", "settlementcurrency"),
  };
}
function parseRow(
  row: readonly unknown[],
  c: ReturnType<typeof columns>,
  isin: string,
) {
  if (
    String(row[c.isin] ?? "")
      .trim()
      .toUpperCase() !== isin
  )
    throw new Error(
      "ISIN differs from the selected holding. Filter to this share class.",
    );
  if (c.currency >= 0 && key(row[c.currency]) !== "gbp")
    throw new Error("Only GBP settlement is supported.");
  const input = key(row[c.kind]);
  const type = kinds[input] ?? input;
  if (type === "statement" && !String(row[c.units] ?? "").trim())
    throw new Error("Enter the closing number of units.");
  if (type === "opening" && !String(row[c.amount] ?? "").trim())
    throw new Error("Enter a verified opening acquisition cost.");
  const entry = brokerEntry.safeParse({
    ref: String(row[c.ref] ?? "").trim(),
    date: dateOf(row[c.date]),
    kind: type,
    units: decimal(row[c.units]).toFixed(),
    amount: minorUnits(decimal(row[c.amount], true)),
    fees: minorUnits(decimal(row[c.fees], true)),
  });
  if (!entry.success)
    throw new Error(entry.error.issues[0]?.message ?? "Invalid entry.");
  return entry.data;
}
export function brokerRows(rows: Grid, isin: string, source = "Sheet") {
  const start = rows.findIndex((r) => {
    const c = columns(r);
    return c.date >= 0 && c.kind >= 0 && c.ref >= 0 && c.isin >= 0;
  });
  const header = rows[start];
  if (!header)
    throw new Error(
      `${source} needs Date, Type, Reference and ISIN columns. Use the template to map a different layout.`,
    );
  const c = columns(header);
  return rows.slice(start + 1).flatMap((row, i) => {
    if (!row.some((x) => String(x ?? "").trim())) return [];
    try {
      return [parseRow(row, c, isin)];
    } catch (error) {
      throw new Error(
        `${source}, row ${start + i + 2} · ${error instanceof Error ? error.message : "Check the entry."}`,
      );
    }
  });
}
export function parseBrokerText(text: string, isin: string) {
  return brokerRows(parseDelimitedText(text), isin, "Import");
}
export async function brokerFile(file: File, isin: string) {
  if (file.size > 5000000) throw new Error("Choose a file smaller than 5 MB.");
  if (!/\.xlsx$/i.test(file.name))
    return parseBrokerText(await file.text(), isin);
  const { default: read } = await import("read-excel-file/browser");
  const sheets = await read(file);
  return sheets.flatMap((s) =>
    s.data.length ? brokerRows(s.data, isin, s.sheet) : [],
  );
}
export function mergeEntries(existing: BrokerEntry[], added: BrokerEntry[]) {
  const byRef = new Map(existing.map((e) => [e.ref, e]));
  for (const entry of added) {
    const prior = byRef.get(entry.ref);
    if (prior && JSON.stringify(prior) !== JSON.stringify(entry))
      throw new Error(
        `Conflicting reference ${entry.ref}. Review both records.`,
      );
    byRef.set(entry.ref, entry);
  }
  return [...byRef.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// Only observed market values bound a return period. Opening acquisition
// cost and reinvested income are not external cash flows.
export function brokerPerformance(entries: BrokerEntry[]) {
  const values = entries
    .filter((e) => e.kind === "statement" && e.amount > 0)
    .map((e) => ({ date: e.date, balance: e.amount / 100 }));
  const flows = entries.flatMap((e) => {
    if (e.kind === "buy")
      return [{ date: e.date, amount: (e.amount + e.fees) / 100 }];
    if (e.kind === "sell")
      return [{ date: e.date, amount: (e.fees - e.amount) / 100 }];
    return [];
  });
  const points = computeLinkedModifiedDietz(values, flows);
  const last = points.at(-1);
  if (last && points[0])
    return {
      from: points[0].date,
      through: last.date,
      percent: (100 * last.totalReturn).toFixed(2),
    };
}

export function reviewImport(
  all: FundScenario[],
  target: FundScenario,
  batch: Record<string, BrokerEntry[]>,
) {
  const group = all.filter(
    (f) =>
      f.accountId && f.memberId === target.memberId && f.isin === target.isin,
  );
  const updated = group.map((f) => ({
    ...f,
    entries: mergeEntries(f.entries ?? [], batch[f.id] ?? []),
  }));
  const report = reconstructHolding(updated);
  const next = all.map((f) => {
    const holding = updated.find((u) => u.id === f.id);
    if (!holding) return f;
    if (holding.entries.length > 5000)
      throw new Error(
        "Use an opening pool and at most 5,000 entries per account.",
      );
    return { ...holding, pooledCost: (report.costs.get(f.id) ?? 0) / 100 };
  });
  const issue = fundLinkIssue(next);
  if (issue) throw new Error(issue);
  const added =
    updated.reduce((n, f) => n + f.entries.length, 0) -
    group.reduce((n, f) => n + (f.entries?.length ?? 0), 0);
  return { report, next, added };
}
