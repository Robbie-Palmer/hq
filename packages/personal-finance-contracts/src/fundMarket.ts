import { z } from "zod";

// Only enable share classes whose identifier, quotation currency and scale have been verified.
export const globalAllCap = {
  isin: "GB00BD3RZ582",
  name: "Vanguard FTSE Global All Cap Index Fund GBP Acc",
  currency: "GBP",
  symbol: "GB00BD3RZ582.EUFUND",
} as const;

// London GBP trading line, accumulating. Keep it separate from the USD listing.
export const sp500Tracker = {
  isin: "IE00BFMXXD54",
  name: "Vanguard S&P 500 UCITS ETF Acc",
  currency: "GBP",
  symbol: "VUAG.LSE",
} as const;

export const FundIsin = z.enum([globalAllCap.isin, sp500Tracker.isin]);
const day = z.iso.date().max(10);
const status = z.enum(["available", "unconfigured", "unavailable", "refreshing"]);
export const FundPrice = z.object({
  date: day,
  price: z.number().min(0.00000001).max(1_000_000),
});
export const FundWeight = z.object({
  dimension: z.enum(["holding", "country", "sector"]),
  label: z.string().trim().min(1).max(300),
  weight: z.number().min(0).max(1),
});
export const FundMarketSchema = z.object({
  isin: FundIsin,
  priceStatus: status,
  holdingsStatus: status,
  prices: z.array(FundPrice).max(10000),
  holdingsDate: day.nullable(),
  weights: z.array(FundWeight).max(20_000),
});
export type FundMarket = z.infer<typeof FundMarketSchema>;

const label = z.string().trim().min(1).max(300);
export const PersonalDisclosure = z
  .object({
    date: day,
    holdings: z
      .array(
        z
          .object({
            name: label,
            country: label.nullable(),
            sector: label.nullable(),
            weight: z.number().min(1e-10).max(1),
          })
          .strict(),
      )
      .min(1)
      .max(15000),
  })
  .strict()
  .refine(
    (snapshot) => snapshot.holdings.reduce((sum, row) => sum + row.weight, 0) <= 1 + 1e-9,
    "The disclosed weights exceed 100%.",
  );
export type PersonalDisclosure = z.infer<typeof PersonalDisclosure>;

// Identifying a private holding never enables third-party price or holdings requests.
export const PersonalIsin = z
  .string()
  .max(12)
  .regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/)
  .refine((isin) => {
    const digits = Array.from(isin, (c) => Number.parseInt(c, 36).toString()).join("");
    let sum = 0;
    for (const [i, digit] of Array.from(digits).reverse().entries()) {
      const value = Number(digit) * (i % 2 ? 2 : 1);
      sum += value > 9 ? value - 9 : value;
    }
    return sum % 10 === 0;
  }, "Invalid ISIN check digit.");

export const CatalogueEntry = z
  .object({
    isin: PersonalIsin,
    name: label,
    category: label,
    policy: z.enum(["accumulation", "distribution", "unknown"]),
    hedging: z.enum(["explicit", "unspecified"]),
    costBps: z.number().int().min(0).max(10000).meta({ format: "int32" }).nullable(),
    costDate: day.nullable(),
    reportDate: day.nullable(),
  })
  .strict();
export type CatalogueEntry = z.infer<typeof CatalogueEntry>;

// One GBP accumulation fund plus residual cash per account statement.
export const PersonalPosition = z.object({
  householdId: z.uuid().max(36),
  sourceId: z.string().min(1).max(300),
  isin: FundIsin,
  date: day,
  units: z.number().min(0).max(1e10).refine(n => Number(n.toFixed(10)) === n),
  cashMinor: z.number().int().min(-1e14).max(1e14).meta({format:"int64"}),
  closingMinor: z.number().int().min(0).max(1e14).meta({format:"int64"}).nullable(),
}).strict();
export type PersonalPosition = z.infer<typeof PersonalPosition>;

export const PersonalCatalogue = z
  .object({
    revision: z.number().int().nonnegative().max(2147483646).meta({ format: "int32" }),
    positions: z.array(PersonalPosition).max(2000).optional(),
    entries: z.array(CatalogueEntry).max(2000),
    allocations: z
      .array(
        z
          .object({
            householdId: z.uuid().max(36),
            sourceId: z.string().min(1).max(300),
            isin: PersonalIsin,
            basisPoints: z.number().int().min(1).max(10000).meta({ format: "int32" }),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict()
  .refine(({ entries, allocations, positions = [] }) => {
    const dates = new Set(positions.map(p => JSON.stringify([p.householdId,p.sourceId,p.date])));
    if (dates.size !== positions.length) return false;
    const ids = new Set(entries.map((e) => e.isin));
    if (ids.size !== entries.length) return false;
    const totals = new Map<string, number>();
    const links = new Set<string>();
    for (const a of allocations) {
      const key = a.householdId + a.sourceId;
      const total = (totals.get(key) ?? 0) + a.basisPoints;
      if (!ids.has(a.isin) || links.has(key + a.isin) || total > 10000) return false;
      totals.set(key, total);
      links.add(key + a.isin);
    }
    return true;
  }, "Check for duplicate position dates or funds, missing ISINs or allocations above 100%.");
export type PersonalCatalogue = z.infer<typeof PersonalCatalogue>;
