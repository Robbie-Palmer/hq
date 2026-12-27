import type { FundMarket } from "personal-finance-contracts/fund-market";
import { parseCsv, stringifyCsv } from "ts-base/csv";
import type { AssetType } from "./account";
export function isInvestment(s: ExposureSource) {
  return (
    !s.cashCurrency && s.assetType !== "property" && s.assetType !== "cash"
  );
}

export type ExposureSource = {
  id: string;
  name: string;
  amount: number;
  cashCurrency?: string;
  instrument?: boolean;
  symbol?: string;
  assetType?: AssetType;
  propertyCurrency?: string;
  propertyCountry?: string;
  propertyRegion?: string;
  accountName?: string;
  accountKey?: string;
};
// The same instrument can appear in more than one account. Its disclosure is
// shared, while the contributions to the portfolio stay separate.
export function distinctSources(sources: ExposureSource[]) {
  return Array.from(new Map(sources.map((s) => [s.id, s])).values());
}

const columns = [
  "Source ID",
  "Source",
  "Holding",
  "Country",
  "Currency",
  "Weight %",
];
export const exposureTemplate = (sources: ExposureSource[]) =>
  stringifyCsv(
    [
      columns,
      ...distinctSources(sources)
        .filter((s) => !s.cashCurrency)
        .map((s) => [s.id, s.name, "", "", "", ""]),
    ],
    { escapeSpreadsheetFormulas: true },
  );

type Slice = {
  holding: string;
  country: string;
  currency: string;
  sector?: string;
  region?: string;
  weight: number;
};

function readWeights(text: string, sources: ExposureSource[]) {
  const groups = new Map<string, Slice[]>();
  if (!text.trim()) return groups;
  const [header, ...rows] = parseCsv(text.trim());
  if (header?.join() !== columns.join())
    throw new Error("Use the original six column headings in the template.");
  for (const [i, row] of rows.entries()) {
    if (row.every((v) => !v.trim())) continue;
    const [id, , holding, country, code, raw] = row.map((v) => v.trim());
    const position = `Row ${i + 2}`;
    if (!id || !sources.some((s) => s.id === id && !s.cashCurrency))
      throw new Error(`${position} needs a current source ID.`);
    if (row.length !== 6) throw new Error(`${position} needs six columns.`);
    if (!holding && !country && !code && !raw) continue;
    const slices = groups.get(id) ?? [];
    slices.push(parseSlice(position, holding, country, code, raw));
    groups.set(id, slices);
  }
  return groups;
}

function parseSlice(
  position: string,
  holding?: string,
  country?: string,
  code?: string,
  raw?: string,
) {
  const weight = Number(raw?.replace(/%$/, ""));
  if (!holding || !Number.isFinite(weight) || weight <= 0 || weight > 100)
    throw new Error(
      `${position} needs a holding and a weight above 0% and up to 100%.`,
    );
  if (code && !/^[A-Za-z]{3}$/.test(code))
    throw new Error(
      `${position} needs a three-letter currency code or a blank.`,
    );
  return {
    holding,
    country: country ?? "",
    currency: code?.toUpperCase() ?? "",
    weight: weight / 100,
  };
}

function residualLabel(
  source: ExposureSource,
  dimension: ExposureDimension,
  expanded: boolean,
) {
  if (dimension === "country") return source.propertyCountry;
  if (dimension === "region") return source.propertyRegion;
  if (dimension === "currency")
    return source.cashCurrency ?? source.propertyCurrency;
  if (
    source.assetType === "property" &&
    (dimension === "holding" || dimension === "sector")
  )
    return "Property equity";
  if (source.cashCurrency && dimension === "sector") return "Cash";
  if (dimension !== "holding") return undefined;
  if (source.cashCurrency) return "Cash";
  return source.instrument && !expanded ? source.name : undefined;
}

export type ExposureScope =
  | "all"
  | "financial"
  | "investments"
  | "cash"
  | "fund";
export type ExposureDimension =
  | "allocation"
  | "holding"
  | "country"
  | "region"
  | "currency"
  | "sector";
export type SourceWeights = {
  ids: Set<string>;
  fractions?: Map<string, number>;
  weights: FundMarket["weights"];
};
function applyWeights(
  weights: Map<string, Slice[]>,
  dimension: ExposureDimension,
  automatic: SourceWeights,
  overridden: Set<string>,
) {
  const rows = automatic.weights
    .filter((w) => w.dimension === dimension)
    .map((w) => ({
      holding: "",
      currency: "",
      country: "",
      [dimension]: w.label,
      weight: w.weight,
    }));
  for (const id of automatic.ids) {
    if (overridden.has(id) && dimension !== "sector") continue;
    const fraction = automatic.fractions?.get(id) ?? 1;
    const contributions =
      fraction === 1
        ? rows
        : rows.map((r) => ({ ...r, weight: r.weight * fraction }));
    const previous =
      dimension === "sector" && overridden.delete(id)
        ? undefined
        : weights.get(id);
    weights.set(id, previous ? previous.concat(contributions) : contributions);
  }
}
function scopedSources(
  sources: ExposureSource[],
  scope: ExposureScope,
  automatic?: SourceWeights,
) {
  switch (scope) {
    case "investments":
      return sources.filter(isInvestment);
    case "financial":
      return sources.filter((s) => s.assetType !== "property");
    case "cash":
      return sources.filter((s) => s.cashCurrency);
    case "fund":
      return sources
        .filter((s) => automatic?.ids.has(s.id))
        .map((s) => ({
          ...s,
          amount: s.amount * (automatic?.fractions?.get(s.id) ?? 1),
        }));
    case "all":
      return sources;
  }
}

export function portfolioExposure(
  sources: ExposureSource[],
  text: string,
  dimension: ExposureDimension,
  automatic?: SourceWeights | SourceWeights[],
  scope: ExposureScope = "all",
  accountKey?: string,
) {
  if (dimension === "region")
    return aggregateExposure(
      sources.filter((s) => s.assetType === "property"),
      dimension,
      new Map(),
    );
  // CSV weights are expressed against whole sources, not constituent funds.
  const weights = readWeights(
    scope === "fund" || scope === "cash" || dimension === "allocation"
      ? ""
      : text,
    sources,
  );
  const datasets = Array.isArray(automatic)
    ? automatic
    : automatic
      ? [automatic]
      : [];
  const overridden = new Set(weights.keys());
  if (dimension !== "allocation" && scope !== "cash") {
    for (const set of datasets)
      applyWeights(
        weights,
        dimension,
        scope === "fund" ? { ...set, fractions: undefined } : set,
        overridden,
      );
  }
  const selected = accountKey
    ? sources.filter((s) => (s.accountKey ?? s.id) === accountKey)
    : sources;
  return aggregateExposure(
    scopedSources(selected, scope, datasets[0]),
    dimension,
    weights,
  );
}

function aggregateExposure(
  sources: ExposureSource[],
  dimension: ExposureDimension,
  weights: Map<string, Slice[]>,
) {
  let total = 0;
  const groups = new Map<
    string,
    { name: string; amount: number; from: Map<string, number> }
  >();
  let unknown = 0;
  function add(label: string | undefined, s: ExposureSource, amount: number) {
    if (!label) {
      unknown += amount;
      if (amount <= 0) return;
    }
    const key = label?.toLowerCase() ?? "";
    const group = groups.get(key) ?? {
      name: label ?? "",
      amount: 0,
      from: new Map<string, number>(),
    };
    group.amount += amount;
    const origin = s.accountName ? `${s.accountName} · ${s.name}` : s.name;
    group.from.set(origin, (group.from.get(origin) ?? 0) + amount);
    groups.set(key, group);
  }
  for (const source of sources) {
    const { amount } = source;
    total += amount;
    if (dimension === "allocation") {
      add(source.assetType, source, amount);
      continue;
    }
    const slices = weights.get(source.id) ?? [];
    const allocated = slices.reduce((sum, s) => sum + s.weight, 0);
    if (allocated > 1 + 1e-9)
      throw new Error(`${source.name} exceeds 100%. Check for duplicate rows.`);
    for (const slice of slices)
      add(slice[dimension], source, amount * slice.weight);
    const fallback = residualLabel(source, dimension, weights.has(source.id));
    add(fallback, source, amount * Math.max(0, 1 - allocated));
  }
  return {
    total,
    unknown,
    unknownFrom: groups.get("")?.from,
    groups: [...groups.values()]
      .filter((g) => g.name && g.amount > 0)
      .sort((a, b) => b.amount - a.amount),
  };
}
