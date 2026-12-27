import { format, isValid, parse } from "date-fns";
import {
  type FundMarket,
  globalAllCap,
  PersonalDisclosure,
} from "personal-finance-contracts/fund-market";
import { parseCsv } from "ts-base/csv";

const text = (cell: unknown) =>
  String(cell ?? "")
    .trim()
    .replace(/\s+/g, " ");

type FundIdentity = { isin: string; name: string };
function sheetKey(name: string) {
  return name
    .toLowerCase()
    .replace(/^vanguard /, "")
    .replace(/\b(ucits|fund|shares|units)\b/g, "")
    .replace(/ - a /g, " ")
    .replace(/\baccumulat(ing|ion)\b/g, "acc")
    .replace(/\bdistributing\b/g, "dist")
    .replace(/\bincome$/, "inc")
    .replace(/[()\s-]+/g, " ")
    .trim();
}

function identifySheet(matrix: unknown[][], today: string, fund: FundIdentity) {
  const header = matrix
    .slice(0, 20)
    .findIndex((row) => row.some((cell) => text(cell) === "% of market value"));
  if (header < 1)
    throw new Error("Choose a Holdings details export with market weights.");
  const metadata = matrix.slice(0, header).flat().map(text);
  const identifiers = metadata.filter((s) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(s));
  if (
    identifiers.length
      ? identifiers.some((id) => id !== fund.isin)
      : !metadata.some(
          (s) =>
            s.startsWith("Vanguard ") && sheetKey(s) === sheetKey(fund.name),
        )
  )
    throw new Error(
      `Expected ${fund.name} (${fund.isin}). Check the share class or use an ISIN-labelled CSV.`,
    );
  const raw = metadata.find((s) => s.startsWith("As at "))?.slice(6) ?? "";
  const date = parse(raw, "d MMM yyyy", new Date(0));
  if (!isValid(date) || format(date, "yyyy-MM-dd") > today)
    throw new Error("Check the holdings date in the spreadsheet.");
  const names = matrix[header]?.map(text) ?? [];
  const col = (name: string) => {
    const index = names.indexOf(name);
    if (index < 0 || names.lastIndexOf(name) !== index)
      throw new Error(`Expected one ${name} column.`);
    return index;
  };
  const name = col("Holding name"),
    weight = col("% of market value"),
    sector = col("Sector"),
    country = col("Region");
  return { header, name, weight, sector, country, date };
}
function fractionOfFund(raw: unknown) {
  const pct = text(raw);
  if (typeof raw === "number") return raw;
  return /^\d+(?:\.\d+)?%$/.test(pct) ? Number(pct.slice(0, -1)) / 100 : NaN;
}

export function parseVanguardHoldings(
  matrix: unknown[][],
  today: string,
  fund: FundIdentity = globalAllCap,
) {
  const { header, name, weight, sector, country, date } = identifySheet(
    matrix,
    today,
    fund,
  );
  const holdings: PersonalDisclosure["holdings"] = [];
  let rounded = 0;
  for (const [i, row] of matrix.entries()) {
    if (
      i <= header ||
      row.every((v) => !text(v)) ||
      text(row[0]).startsWith("Total allocation percentages")
    )
      continue;
    const fraction = fractionOfFund(row[weight]);
    if (
      !text(row[name]) ||
      !Number.isFinite(fraction) ||
      fraction < 0 ||
      fraction > 1
    )
      throw new Error(`Check the holding and percentage on row ${i + 1}.`);
    if (!fraction) {
      rounded++;
      continue;
    }
    holdings.push({
      name: text(row[name]),
      weight: fraction,
      country: text(row[country]) || null,
      sector: text(row[sector]) || null,
    });
  }
  return validateSnapshot(format(date, "yyyy-MM-dd"), holdings, rounded);
}

export const holdingsHeader = "ISIN,Date,Holding,Weight %,Sector,Country";
export function parseFundHoldings(csv: string, today: string, isin: string) {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, "").trim());
  if (header?.length !== 6 || header.join(",") !== holdingsHeader)
    throw new Error("Use the holdings CSV template.");
  const date = rows[0]?.[1]?.trim() ?? "";
  if (!date || date > today) throw new Error("Check the holdings date.");
  const holdings: PersonalDisclosure["holdings"] = [];
  let rounded = 0;
  for (const [i, row] of rows.entries()) {
    if (!row.some((s) => s.trim())) continue;
    const [id, day, name, pct, sector, country] = row.map((s) => s.trim());
    if (
      row.length !== 6 ||
      id !== isin ||
      day !== date ||
      !name ||
      !pct ||
      !/^\d+(?:\.\d+)?%?$/.test(pct)
    )
      throw new Error(
        `Expected ${isin}, one reporting date, a holding and a percentage on row ${i + 2}.`,
      );
    const weight = Number(pct.replace(/%$/, "")) / 100;
    if (weight === 0) {
      rounded++;
      continue;
    }
    holdings.push({
      name,
      weight,
      sector: sector || null,
      country: country || null,
    });
  }
  return validateSnapshot(date, holdings, rounded);
}
function validateSnapshot(
  date: string,
  holdings: PersonalDisclosure["holdings"],
  rounded: number,
) {
  const checked = PersonalDisclosure.safeParse({
    date,
    holdings,
  });
  if (!checked.success)
    throw new Error(
      "Check the file for missing positions or weights exceeding 100%.",
    );
  return { snapshot: checked.data, rounded };
}

export function disclosureWeights(
  snapshot: PersonalDisclosure,
): FundMarket["weights"] {
  const weights: FundMarket["weights"] = [];
  for (const [key, dimension] of [
    ["name", "holding"],
    ["country", "country"],
    ["sector", "sector"],
  ] as const) {
    const totals = new Map<string, number>();
    for (const row of snapshot.holdings) {
      const label = row[key];
      if (label) totals.set(label, (totals.get(label) ?? 0) + row.weight);
    }
    for (const [label, weight] of totals)
      weights.push({ label, dimension, weight });
  }
  return weights;
}
