import {
  CatalogueEntry,
  globalAllCap,
  type PersonalCatalogue,
} from "personal-finance-contracts/fund-market";
import { parseCsv } from "ts-base/csv";
import { distinctSources, type ExposureSource, isInvestment } from "./exposure";

export const defaultFund: CatalogueEntry = {
  isin: globalAllCap.isin,
  name: globalAllCap.name,
  category: "Equity",
  policy: "accumulation",
  hedging: "unspecified",
  costBps: null,
  costDate: null,
  reportDate: null,
};

export const catalogueHeader =
  "ISIN,search_label,category,distribution_policy,hedging_in_name,ongoing_cost,ongoing_cost_date,report_date,source_page";

function parseEntry(row: string[], i: number) {
  const [isin, name, category, policy, hedging, cost, costDate, reportDate] =
    row.map((s) => s.trim());
  const parsed = CatalogueEntry.safeParse({
    isin: isin?.toUpperCase(),
    name,
    category: category || "Other",
    policy: policy || "unknown",
    hedging: hedging || "unspecified",
    costBps: cost
      ? /^\d+(?:\.\d{1,2})?%$/.test(cost)
        ? Math.round(Number(cost.slice(0, -1)) * 100)
        : NaN
      : null,
    costDate: costDate || null,
    reportDate: reportDate || null,
  });
  if (!parsed.success || row.length !== 9)
    throw new Error(`Check the ISIN, name, fees and dates on row ${i + 2}.`);
  return parsed.data;
}

function olderEntry(next: CatalogueEntry, previous?: CatalogueEntry) {
  return (
    (previous?.reportDate ?? "") > (next.reportDate ?? "") ||
    (previous?.costDate ?? "") > (next.costDate ?? "")
  );
}

export function importCatalogue(csv: string, existing: CatalogueEntry[]) {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, "").trim());
  if (header?.join(",") !== catalogueHeader || header.length !== 9)
    throw new Error("Choose a fund catalogue CSV with the template headings.");
  const merged = new Map(existing.map((e) => [e.isin, e]));
  const seen = new Set<string>();
  let skipped = 0;
  for (const [i, row] of rows.entries()) {
    if (!row.some((s) => s.trim())) continue;
    const entry = parseEntry(row, i);
    if (seen.has(entry.isin))
      throw new Error(`Duplicate ISIN on row ${i + 2}.`);
    seen.add(entry.isin);
    const previous = merged.get(entry.isin);
    if (olderEntry(entry, previous)) {
      skipped++;
      continue;
    }
    merged.set(entry.isin, entry);
  }
  if (!seen.size || merged.size > 2000)
    throw new Error("Use a catalogue with 1 to 2,000 share classes.");
  return {
    entries: [...merged.values()],
    accepted: seen.size - skipped,
    skipped,
  };
}

export function fundLinks(
  sources: ExposureSource[],
  householdId: string,
  catalogue: PersonalCatalogue,
) {
  const entries = new Map(
    [defaultFund, ...catalogue.entries].map((e) => [e.isin, e]),
  );
  const links = new Map<string, Map<string, number>>();
  const locked = new Set<string>();
  function add(isin: string, id: string, fraction: number) {
    const map = links.get(isin) ?? new Map<string, number>();
    map.set(id, fraction);
    links.set(isin, map);
  }
  function applyLinks(s: ExposureSource) {
    for (const link of catalogue.allocations)
      if (link.householdId === householdId && link.sourceId === s.id)
        add(link.isin, s.id, link.basisPoints / 10000);
  }
  for (const s of distinctSources(sources).filter(isInvestment)) {
    if (s.symbol && entries.has(s.symbol)) {
      locked.add(s.id);
      add(s.symbol, s.id, 1);
    } else {
      applyLinks(s);
    }
  }
  return { entries, links, locked };
}
