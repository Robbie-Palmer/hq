import { z } from "zod";
import { FundPrice, FundWeight, globalAllCap, sp500Tracker, type FundMarket } from "personal-finance-contracts/fund-market";
import { loadFundMarket, type RuntimeDatabase } from "personal-finance-data";
import type { Bindings } from "./runtime";

const percent = z.number().min(0).max(100);
const holdings = z.array(z.object({ name: z.string(), weight: percent.nullable() })).max(19_000);
const breakdown = z.array(z.object({ label: z.string(), weight: percent })).max(500);
const facts = z.object({
  isin: z.string(),
  demo: z.boolean().optional(),
  data: z.object({
    dataAsOf: z.iso.date(),
    holdingsBasis: z.enum(["portfolio", "substituteBasket"]).nullable(),
    topHoldings: holdings,
    indexTopHoldings: holdings.optional(),
    geography: breakdown,
    sector: breakdown,
  }),
});

export function parseHoldings(raw: unknown, isin: string, today: string) {
  const response = facts.parse(raw);
  const { data } = response;
  if (response.demo || response.isin !== isin || data.dataAsOf > today)
    throw new Error("Unexpected share class or factsheet date");
  const positions = data.holdingsBasis === "portfolio" ? data.topHoldings : (data.indexTopHoldings ?? []);
  const weights = [
    ...positions.map(({ name, weight }) => ({ dimension: "holding", label: name, weight })),
    ...data.geography.map((row) => ({ dimension: "country", ...row })),
    ...data.sector.map((row) => ({ dimension: "sector", ...row })),
  ].flatMap((row) => (row.weight ? [FundWeight.parse({ ...row, weight: row.weight / 100 })] : []));
  if (!weights.length) throw new Error("No disclosed weights");
  for (const dimension of new Set(weights.map((row) => row.dimension))) {
    const total = weights
      .filter((row) => row.dimension === dimension)
      .reduce((sum, row) => sum + row.weight, 0);
    if (total > 1.000000001) throw new Error("Excess exposure");
  }
  return { date: data.dataAsOf, weights };
}

export function parsePrices(raw: unknown, from: string, today: string) {
  const rows = z
    .array(z.object({ date: z.iso.date(), close: z.number() }))
    .min(1)
    .max(366)
    .parse(raw);
  const dates = new Set<string>();
  return rows.map(({ date, close }) => {
    if (date < from || date > today || dates.has(date)) throw new Error("Unexpected price date");
    dates.add(date);
    // Adjusted closes incorporate distributions. A valuation needs the quoted unit price.
    return FundPrice.parse({ date, price: close });
  });
}

async function download(url: URL, headers?: Record<string, string>) {
  const result = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!result.ok || !result.body) throw new Error("Fund provider unavailable");
  const reader = result.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4_194_304) {
      await reader.cancel();
      throw new Error("Oversized fund response");
    }
    body += decoder.decode(value, { stream: true });
  }
  return JSON.parse(body + decoder.decode()) as unknown;
}

export function fundMarket(
  db: RuntimeDatabase,
  isin: FundMarket["isin"],
  env: Pick<Bindings, "FUND_MARKET_USER_ID" | "EODHD_API_TOKEN" | "FUNDFACTS_API_KEY">,
) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const from = new Date(+now - 364 * 86400000).toISOString().slice(0, 10);
  const token = env.EODHD_API_TOKEN;
  const fund = isin === globalAllCap.isin ? globalAllCap : sp500Tracker;
  const key = isin === globalAllCap.isin ? env.FUNDFACTS_API_KEY : undefined;
  return loadFundMarket(
    db,
    isin,
    env.FUND_MARKET_USER_ID ?? "",
    {
      prices: token
        ? async () => {
            const url = new URL(`https://eodhd.com/api/eod/${fund.symbol}`);
            url.search = new URLSearchParams({
              api_token: token,
              fmt: "json",
              period: "d",
              from,
              to: today,
            }).toString();
            return parsePrices(await download(url), from, today);
          }
        : undefined,
      holdings: key
        ? async () => {
            const url = new URL(`https://fundfactsapi.com/api/v1/funds/${isin}`);
            return parseHoldings(await download(url, { Authorization: `Bearer ${key}` }), isin, today);
          }
        : undefined,
    },
    now,
  );
}
