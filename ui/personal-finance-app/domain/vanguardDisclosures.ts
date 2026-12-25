import { format, isValid, parse } from "date-fns";
import { minorUnits } from "finance-money";

export function statementDate(value: string) {
  const parsed = parse(
    value,
    value.includes("/") ? "dd/MM/yyyy" : "d MMMM yyyy",
    new Date(0),
  );
  if (!isValid(parsed)) throw new Error("Check the dates on the statement.");
  return format(parsed, "yyyy-MM-dd");
}
export function pence(s: string | undefined) {
  if (!s || !/^-?£(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(s))
    throw new Error("Check the printed GBP amounts.");
  return minorUnits(s.replace(/[£,]/g, ""));
}

export function unique(text: string, pattern: RegExp, label: string) {
  const matches = Array.from(text.matchAll(pattern));
  if (matches.length !== 1 || !matches[0])
    throw new Error(`Expected one ${label}. Check the pasted text.`);
  return matches[0];
}
export function transferConfirmation(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  const table = unique(
    clean,
    /Transfer Statement Transferring pension scheme Policy number Transfer method Transfer Value Received Transfer type (.{1,120}?) (?:\[?redacted\]?|[A-Z-]*\d[\w-]*|\*+) Cash (£[\d,.]+) Accumulation$/gi,
    "cash transfer table",
  );
  const source = table[1] ?? "";
  const amount = pence(table[2]);
  const stated =
    /pension transfer from (.{1,120}?) to Vanguard has been completed/i.exec(
      clean,
    )?.[1];
  if (
    !amount ||
    !source ||
    /[£\d]/.test(source) ||
    (stated && stated.toLowerCase() !== source.toLowerCase())
  )
    throw new Error(
      "Check the scheme and transfer amount. Replace the policy number with REDACTED.",
    );
  return { source, amount };
}

function feeSummary(text: string) {
  const m = unique(
    text,
    /Account fees? (£[\d,.]+) (\d+\.\d{2}%) Fund Management Costs (£[\d,.]+) (\d+\.\d{2}%) Total (£[\d,.]+) (\d+\.\d{2}%)/gi,
    "annual fee summary",
  );
  const account = pence(m[1]),
    fund = pence(m[3]),
    total = pence(m[5]);
  // Percentages are rounded separately to hundredths of a percentage point.
  const bps = (s: string | undefined) => Number(s?.replace(/[.%]/g, ""));
  if (Math.abs(bps(m[2]) + bps(m[4]) - bps(m[6])) > 1)
    throw new Error("Check the annual fee percentages.");
  if (account + fund !== total)
    throw new Error("Account fees and fund charges do not add up.");
  return { account, fund, total, rate: m[6] };
}
function checkReduction(text: string, closing: number, total: number) {
  if (!/Costs and charges have reduced/i.test(text)) return;
  const values = unique(
    text,
    /Costs and charges have reduced this investment from (£[\d,]+\.\d{2}) to (£[\d,]+\.\d{2})\. This is a reduction of (£[\d,]+\.\d{2})(?=\.?(?: |$))/gi,
    "charge reconciliation",
  );
  if (
    pence(values[1]) !== closing + total ||
    pence(values[2]) !== closing ||
    pence(values[3]) !== total
  )
    throw new Error("The annual charges disagree with the stated reduction.");
}
function productFees(text: string, closing: number) {
  const balance = unique(
    text,
    /Account Balance (£[\d,.]+) Total Costs and Charges/gi,
    "product balance",
  );
  if (pence(balance[1]) !== closing)
    throw new Error("Annual charges refer to a different balance.");
  const fees = feeSummary(text);
  checkReduction(text, closing, fees.total);
  if (
    !/Investment name One-off .*?On-going .*?Transactional .*?Incidental .*?Total /i.test(
      text,
    )
  )
    throw new Error("Check the order of the annual fund charge columns.");
  const breakdown = unique(
    text,
    /Total ((?:£[\d,.]+ \([\d.]+%\)\s*){5})/gi,
    "fund charge breakdown",
  );
  const [oneOff, ongoing, trading, incidental, sum] =
    (breakdown[1] ?? "").match(/£[\d,.]+/g)?.map(pence) ?? [];
  if (
    oneOff == null ||
    ongoing == null ||
    trading == null ||
    incidental == null ||
    sum !== fees.fund ||
    oneOff + ongoing + trading + incidental !== sum
  )
    throw new Error("The fund charge breakdown does not match the total.");
  return { ...fees, oneOff, ongoing, trading, incidental };
}

export function annualCharges(
  text: string,
  products: { product: string; closing: number }[],
  closing: number,
) {
  // These are annual disclosures, not transactions in the statement quarter.
  const clean = text.replace(/ ?\[\d+\]/g, "");
  // PDF extraction flattens line breaks. Only start a product heading after
  // a table total, a sentence, or the printed annual charges section title.
  const [summary = "", ...sections] = clean.split(
    /(?<=\. |%\)? |Section 2 [–-] Annual Costs? (?:&|and) Charges )(ISA|Vanguard Personal Pension) Costs and Charges Disclosure\b/i,
  );
  const headings = clean.match(/\bCosts and Charges Disclosure\b/gi) ?? [];
  if (headings.length * 2 !== sections.length)
    throw new Error(
      "Check the product name in each annual disclosure heading.",
    );
  const total = feeSummary(summary);
  checkReduction(summary, closing, total.total);
  const balance = unique(
    summary,
    /Total Costs and Charges Account Balance (£[\d,.]+)(?= |$)|Account Balance (£[\d,.]+) Total Costs and Charges/gi,
    "overall balance",
  );
  if (
    pence(balance[1] ?? balance[2]) !== closing ||
    sections.length !== 2 * products.length
  )
    throw new Error("Include every product’s costs for this statement.");
  const parts = products.map(({ product, closing }) => {
    const i = sections.findIndex(
      (label, index) =>
        index % 2 === 0 && label.toLowerCase() === product.toLowerCase(),
    );
    if (i < 0) throw new Error(`Missing charges for ${product}.`);
    return { product, ...productFees(sections[i + 1] ?? "", closing) };
  });
  for (const key of ["account", "fund", "total"] as const) {
    if (parts.reduce((n, p) => n + p[key], 0) !== total[key])
      throw new Error(
        "Product charges do not reconcile to the annual summary.",
      );
  }
  return { total, parts };
}

function balanceAt(text: string) {
  const row = unique(
    text,
    /Total amount of money in your account on (\d{1,2} \w+ \d{4}) (£[\d,.]+)(?= |$)/gi,
    "dated pension balance",
  );
  return { date: statementDate(row[1] ?? ""), amount: pence(row[2]) };
}
export function annualBenefit(raw: string) {
  const text = raw.replace(/\s+/g, " ").replace(/[’']/g, "'");
  const issued = statementDate(
    unique(text, /Statement date (\d+ \w+ \d{4})/gi, "issue date")[1] ?? "",
  );
  // The graphical headline can have doubled characters after copying a PDF.
  // Always use the detailed year table, checked against the transfer value.
  const table = unique(
    text,
    /Last year (.+?) This year (.+?) If your money had been transferred to another pension scheme on (\d+ \w+ \d{4}), we would have sent (£[\d,.]+)(?= |$)/gi,
    "pension year table",
  );
  const opening = balanceAt(table[1] ?? "");
  const year = table[2] ?? "";
  const closing = balanceAt(year);
  if (
    opening.date >= closing.date ||
    closing.date > issued ||
    closing.date !== statementDate(table[3] ?? "") ||
    closing.amount !== pence(table[4])
  )
    throw new Error("Check the pension year and closing transfer value.");
  const row = (pattern: RegExp) =>
    pence(unique(year, pattern, "pension movement")[1]);
  const personal = row(/You've saved into your account (£[\d,.]+)(?= |$)/gi);
  const employer = row(/Your employer has added (£[\d,.]+)(?= |$)/gi);
  const relief = row(
    /The Government has added through tax relief (£[\d,.]+)(?= |$)/gi,
  );
  const change = unique(
    year,
    /After charges, the value of your investment has gone (up|down) by (£[\d,.]+)(?= |$)/gi,
    "investment change",
  );
  const growth =
    pence(change[2]) * (change[1]?.toLowerCase() === "down" ? -1 : 1);
  const incoming = row(
    /You've transferred money in from another pension scheme (£[\d,.]+)(?= |$)/gi,
  );
  const outgoing = row(
    /You've transferred out to another pension scheme (£[\d,.]+)(?= |$)/gi,
  );
  const benefits = row(
    /Money you've taken from your pension scheme as benefits (£[\d,.]+)(?= |$)/gi,
  );
  if (
    opening.amount +
      personal +
      employer +
      relief +
      growth +
      incoming -
      outgoing -
      benefits !==
    closing.amount
  )
    throw new Error(
      "The pension movements do not reconcile to the closing balance.",
    );
  const forecast = illustration(text);
  if (forecast.date <= issued)
    throw new Error("Check the retirement illustration date.");
  return {
    issued,
    opening,
    closing,
    personal,
    employer,
    relief,
    growth,
    incoming,
    outgoing,
    benefits,
    illustration: forecast,
  };
}
function illustration(text: string) {
  const m = unique(
    text,
    /2\. How much money you could have on (\d+ \w+ \d{4}) \(when you have told us you plan to retire\) Your account could be worth (£[\d,.]+)(?= |$)/gi,
    "retirement illustration",
  );
  const income = unique(
    text,
    /That income could be worth (£[\d,.]+) a year/gi,
    "illustrated annual income",
  );
  const growth = unique(
    text,
    /grow at an average of (\d+(?:\.\d+)?%) a year \(after inflation\)/gi,
    "real growth assumption",
  );
  const inflation = unique(
    text,
    /inflation rate of (\d+(?:\.\d+)?%) each year/gi,
    "inflation assumption",
  );
  return {
    date: statementDate(m[1] ?? ""),
    pot: pence(m[2]),
    income: pence(income[1]),
    growth: growth[1],
    inflation: inflation[1],
  };
}
