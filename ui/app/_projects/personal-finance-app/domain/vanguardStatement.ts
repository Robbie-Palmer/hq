import { differenceInCalendarDays, format, isValid, parse } from "date-fns";
import { Decimal } from "finance-money";
import {
  annualBenefit,
  annualCharges,
  statementDate as date,
  pence,
  transferConfirmation,
  unique,
} from "./vanguardDisclosures";

const products = ["ISA", "Vanguard Personal Pension"] as const;
type Product = (typeof products)[number];
type Valuation = { opening: number; closing: number };

function valuationTable(text: string) {
  const rows = new Map<Product, Valuation>();
  // Consume every row in order. Searching for a suffix such as ISA would
  // also accept Junior ISA, even when every printed total reconciles.
  const row =
    /^(ISA|Vanguard Personal Pension|Account total) (-?£[\d,]+\.\d{2}) (-?£[\d,]+\.\d{2})(?: |$)/i;
  let remaining = text;
  while (remaining) {
    const match = row.exec(remaining);
    if (!match) break;
    const label = match[1]?.toLowerCase();
    const values = { opening: pence(match[2]), closing: pence(match[3]) };
    if (label === "account total") return { rows, total: values };
    const product = products.find((p) => p.toLowerCase() === label);
    if (!product || rows.has(product))
      throw new Error("Check for duplicate product rows.");
    rows.set(product, values);
    remaining = remaining.slice(match[0].length);
  }
  throw new Error(
    "Check the product table. Only ISA and Vanguard Personal Pension rows are supported.",
  );
}

function productSections(
  text: string,
  rows: Map<Product, Valuation>,
  from: string,
  through: string,
) {
  const [, ...sections] = text.split(
    /Your (ISA|Vanguard Personal Pension) summary/i,
  );
  if (sections.length !== rows.size * 2)
    throw new Error("Check for missing or duplicate product sections.");
  return products.flatMap((product) => {
    const summary = rows.get(product);
    if (!summary) return [];
    const i = sections.findIndex(
      (label, index) =>
        index % 2 === 0 && label.toLowerCase() === product.toLowerCase(),
    );
    if (i < 0)
      throw new Error("Check for missing or duplicate product sections.");
    return [
      productStatement(product, summary, sections[i + 1] ?? "", from, through),
    ];
  });
}

function positiveDecimal(value: string) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw new Error("Check the printed units and unit price.");
  const parsed = new Decimal(value.replaceAll(",", ""));
  if (!parsed.gt(0)) throw new Error("Units and price must be positive.");
  return parsed;
}
function holdings(text: string) {
  const cash = unique(
    text,
    /Cash account - - ([-£\d,.]+)(?= |$)/gi,
    "cash balance",
  )[1];
  const table = unique(
    text,
    /Description Quantity Price Value (.+?) Cash account/gi,
    "holdings table",
  )[1];
  if (!cash || !table)
    throw new Error("Include the full investments table and cash account.");
  const row = /(?:^| )([^£]+?) ([\d,.]+) £([\d,.]+) (£[\d,]+\.\d{2})(?= |$)/y;
  const positions = [];
  while (row.lastIndex < table.length) {
    const m = row.exec(table);
    if (!m) throw new Error("Check the holdings layout.");
    positions.push({
      fund: m[1]?.trim(),
      units: m[2],
      price: m[3],
      value: pence(m[4]),
    });
  }
  for (const item of positions) {
    if (!item.units || !item.price)
      throw new Error("Check the holdings layout.");
    const units = positiveDecimal(item.units);
    const price = positiveDecimal(item.price);
    // Both columns may be rounded. The value must lie inside those bounds.
    const half = (v: string) =>
      new Decimal(10).pow(-(v.split(".")[1]?.length ?? 0)).div(2);
    const du = half(item.units);
    const dp = half(item.price);
    const lower = units.minus(du).mul(price.minus(dp)).minus("0.005");
    const upper = units.plus(du).mul(price.plus(dp)).plus("0.005");
    const printed = new Decimal(item.value).div(100);
    if (printed.lt(lower) || printed.gt(upper))
      throw new Error(
        "Units and price disagree with the printed holding value.",
      );
  }
  return { cash: pence(cash), positions };
}
function activity(text: string, from: string, through: string) {
  const entries = Array.from(
    text.matchAll(
      /(\d{2}\/\d{2}\/\d{4}) (.+?) (-?£[\d,]+\.\d{2}) (-?£[\d,]+\.\d{2})(?= |$)/g,
    ),
    (m) => ({
      date: date(m[1] ?? ""),
      description: m[2] ?? "",
      amount: pence(m[3]),
      balance: pence(m[4]),
    }),
  );
  for (const [i, row] of entries.entries()) {
    const prior = entries[i - 1];
    if (
      row.date < from ||
      row.date > through ||
      (prior &&
        (row.date < prior.date || prior.balance + row.amount !== row.balance))
    )
      throw new Error("Check the activity dates and running cash balances.");
  }
  if (
    !entries.length ||
    text.match(/£/g)?.length !== entries.length * 2 ||
    entries.length !== text.match(/\d{2}\/\d{2}\/\d{4}/g)?.length
  )
    throw new Error("Include all activity rows, with amounts and balances.");
  return entries;
}
function productStatement(
  product: Product,
  summary: Valuation,
  block: string,
  from: string,
  through: string,
) {
  const [details, transactions, ...extra] = block.split(
    /Transaction date Transaction details Cash amount Cash balance/i,
  );
  if (extra.length) throw new Error("Duplicate activity table.");
  if (!details || !transactions)
    throw new Error(
      `Include the ${product} investments and activity sections.`,
    );
  const heading = new RegExp(
    String.raw`Your ${product} investments at (\d+ \w+ \d{4})`,
    "i",
  ).exec(details)?.[1];
  if (!heading || date(heading) !== through)
    throw new Error("The valuation dates differ.");
  const { cash, positions } = holdings(details);
  const period =
    /Activity from (.+?) to (.+?) for your (ISA|Vanguard Personal Pension)\b/i.exec(
      details,
    );
  if (
    !period?.[1] ||
    !period[2] ||
    period[3]?.toLowerCase() !== product.toLowerCase() ||
    date(period[1]) !== from ||
    date(period[2]) !== through
  )
    throw new Error(
      "The activity period or product differs from the valuation.",
    );
  const entries = activity(transactions, from, through);
  if (entries.at(-1)?.balance !== cash)
    throw new Error(
      "The final cash balance differs from the investments table.",
    );
  // Unit counts and prices on this statement are rounded. Use the line values as printed.
  const total = positions.reduce((n, p) => n + p.value, cash);
  if (total !== summary.closing)
    throw new Error(
      `${product} holdings and cash do not reconcile to its closing value.`,
    );
  const transfer = /Cash for transfer of NPR/i.test(details)
    ? unique(
        details,
        /Cash for transfer of NPR (£[\d,]+\.\d{2})(?= |$)/gi,
        "transfer summary",
      )[1]
    : undefined;
  return {
    product,
    ...summary,
    cash,
    positions,
    entries,
    transfer: transfer ? pence(transfer) : 0,
    wrapper: product === "ISA" ? "isa" : "pension",
  };
}
export type StatementProduct = ReturnType<typeof productStatement>;

export function regularStatement(raw: string) {
  const full = raw.replace(/\s+/g, " ").trim();
  // The PDF text layer puts the balance before the title. Clipboard order
  // can be reversed, and pasted excerpts may omit the introduction.
  const split = full.search(
    /Your Annual Costs? (?:and|&) Charges Statement Section 1\b|Total Costs and Charges Account Balance|Account Balance £[\d,.]+ Total Costs and Charges/i,
  );
  const text = split < 0 ? full : full.slice(0, split);
  const periods = [
    ...full.matchAll(
      /Your Regular Statement(?: (?:&|and) Annual Costs? (?:&|and) Charges Statement)? for (\d+ \w+ \d{4}) to (\d+ \w+ \d{4})/gi,
    ),
  ];
  const match = periods[0];
  if (periods.length !== 1 || !match?.[1] || !match[2])
    throw new Error(
      "Paste one Regular Statement including the statement dates.",
    );
  const from = date(match[1]),
    through = date(match[2]);
  const heading = unique(
    text,
    /Product Value on (\d+ \w+ \d{4}) Value on (\d+ \w+ \d{4}) /gi,
    "product table",
  );
  if (
    !heading?.[1] ||
    !heading[2] ||
    date(heading[1]) !== from ||
    date(heading[2]) !== through ||
    from >= through
  )
    throw new Error(
      "The dates on the product table do not match this statement.",
    );
  const { rows, total } = valuationTable(
    text.slice(heading.index + heading[0].length),
  );
  const parts = productSections(text, rows, from, through);
  const difference = total.closing - parts.reduce((n, p) => n + p.closing, 0);
  if (
    !parts.length ||
    Math.abs(difference) > 1 ||
    Math.abs(total.opening - parts.reduce((n, p) => n + p.opening, 0)) > 1
  )
    throw new Error(
      "Include every product. This import supports ISA and Vanguard Personal Pension statements.",
    );
  const combined = /Annual Costs? (?:&|and) Charges Statement/i.test(match[0]);
  if (combined && split < 0)
    throw new Error(
      "Include the annual charges pages with the combined statement.",
    );
  const costs =
    split < 0
      ? undefined
      : annualCharges(full.slice(split), parts, total.closing);
  return { from, through, parts, difference, costs };
}

function field(text: string, pattern: RegExp) {
  const value = unique(
    text,
    new RegExp(pattern.source, "gi"),
    "contract note field",
  )[1];
  if (!value) throw new Error("Paste one complete Vanguard buy contract note.");
  return value;
}
function noteDate(text: string, kind: string) {
  const value = field(
    text,
    new RegExp(String.raw`${kind} date and time: (\d+ \w+ \d{4})`, "i"),
  );
  const parsed = parse(value, "d MMM yyyy", new Date(0));
  if (!isValid(parsed))
    throw new Error("Check the dates on the contract note.");
  return format(parsed, "yyyy-MM-dd");
}
export function buyContract(raw: string) {
  const text = raw.replace(/\s+/g, " ").trim();
  if (
    text.match(/transaction details/gi)?.length !== 1 ||
    /(?:Junior|Lifetime) ISA/i.test(text)
  )
    throw new Error("Paste one buy contract note at a time.");
  const product = field(
    text,
    /(ISA|Vanguard Personal Pension|General Account) - buy transaction details/,
  );
  const fund = field(text, /Fund name - (.+?) Fund manager:/);
  const isin = field(text, /\(ISIN\): ([A-Z]{2}[A-Z0-9]{9}\d)\b/);
  const ref = field(text, /Order reference: ([\w-]+)/);
  const order = noteDate(text, "Order");
  const trade = noteDate(text, "Transaction");
  const printedPrice = field(text, /Unit price: £(\S+)/);
  const price = printedPrice.replaceAll(",", "");
  const printedUnits = field(text, /Number of units purchased: (\S+)/);
  const units = printedUnits.replaceAll(",", "");
  const amount = pence(field(text, /Amount invested: (£[\d,]+\.\d{2})(?= |$)/));
  // The number of units on the note is printed to a limited precision.
  const tolerance = positiveDecimal(printedPrice)
    .mul(10 ** -(units.split(".")[1]?.length ?? 0))
    .div(2)
    .plus("0.005");
  if (
    order > trade ||
    amount <= 0 ||
    positiveDecimal(printedUnits)
      .mul(price)
      .minus(new Decimal(amount).div(100))
      .abs()
      .gt(tolerance)
  )
    throw new Error("Check the contract dates, amount, units and unit price.");
  return { product, fund, isin, ref, order, trade, price, units, amount };
}

export function matchContract(
  statement: ReturnType<typeof regularStatement>,
  note: ReturnType<typeof buyContract>,
) {
  const part = statement.parts.find(
    (p) => p.product.toLowerCase() === note.product.toLowerCase(),
  );
  const name = note.fund.replace(/^Vanguard /i, "").toLowerCase();
  const matches = part?.entries.filter((e) => {
    const buy = /^Bought ([\d,.]+) (.+)$/i.exec(e.description);
    const days = differenceInCalendarDays(e.date, note.trade);
    return (
      buy?.[1] &&
      days >= 0 &&
      days <= 7 &&
      e.amount === -note.amount &&
      positiveDecimal(buy[1]).eq(note.units) &&
      buy[2]?.replace(/^Vanguard /i, "").toLowerCase() === name
    );
  });
  if (matches?.length !== 1)
    throw new Error(
      "No unique matching purchase in this product within seven days of execution.",
    );
  return matches[0]?.date;
}

function transferReceipt(
  report: ReturnType<typeof regularStatement>,
  transfer: ReturnType<typeof transferConfirmation>,
) {
  const pension = report.parts.find((p) => p.wrapper === "pension");
  const deposits = pension?.entries.filter(
    (e) =>
      /^Deposit via direct credit$/i.test(e.description) &&
      e.amount === transfer.amount,
  );
  if (pension?.transfer !== transfer.amount || deposits?.length !== 1)
    throw new Error(
      "No unique pension transfer receipt for that amount. Check the statement period.",
    );
  return deposits[0]?.date;
}
export function reviewVanguard(raw: string, supporting: string) {
  const main = raw.replace(/\s+/g, " ").trim();
  const other = supporting.replace(/\s+/g, " ").trim();
  if (!main && !other) throw new Error("Paste a Vanguard document first.");
  const docs = [main, other].filter(Boolean);
  const statement = docs.find((t) => /Your Regular Statement/i.test(t));
  const benefit = docs.find((t) => /Statement date \d+ \w+ \d{4}/i.test(t));
  const transfer = docs.find((t) => /Transfer Statement/i.test(t));
  const contract = docs.find((t) => /buy transaction details/i.test(t));
  const found = [statement, benefit, transfer, contract].filter(Boolean);
  if (
    found.length !== docs.length ||
    new Set(found).size !== found.length ||
    (docs.length > 1 && (!statement || benefit))
  )
    throw new Error(
      "Paste one supported document per box. Pair a regular statement with one buy note or transfer confirmation.",
    );
  const report = statement ? regularStatement(statement) : undefined;
  const note = contract ? buyContract(contract) : undefined;
  const moved = transfer ? transferConfirmation(transfer) : undefined;
  return {
    report,
    note,
    benefit: benefit ? annualBenefit(benefit) : undefined,
    transfer: moved,
    posted: report && note ? matchContract(report, note) : undefined,
    receipt: report && moved ? transferReceipt(report, moved) : undefined,
  };
}
