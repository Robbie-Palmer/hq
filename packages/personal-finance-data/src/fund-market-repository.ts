import { and, desc, eq, lte, sql } from "drizzle-orm";
import { FundMarketSchema, type FundMarket } from "personal-finance-contracts/fund-market";
import type { RuntimeDatabase, RuntimeTransaction } from "./connection";
import { fundPrice, fundRefresh, fundWeight } from "./project-schema";

type Isin = FundMarket["isin"];
type Snapshot = { date: string; weights: FundMarket["weights"] };
type Providers = {
  prices?: () => Promise<FundMarket["prices"]>;
  holdings?: () => Promise<Snapshot>;
};
const day = 86_400_000;

async function storeWeights(tx: RuntimeTransaction, isin: string, { date, weights }: Snapshot) {
  const checked = FundMarketSchema.shape.weights.nonempty().parse(weights);
  await tx.delete(fundWeight).where(and(eq(fundWeight.isin, isin), eq(fundWeight.date, date)));
  const rows = checked.map((weight, ordinal) => ({ isin, date, ordinal, ...weight }));
  for (let offset = 0; offset < rows.length; offset += 500)
    await tx.insert(fundWeight).values(rows.slice(offset, offset + 500));
}

async function refresh<T>(
  db: RuntimeDatabase,
  isin: string,
  feed: keyof Providers,
  now: Date,
  load: (() => Promise<T>) | undefined,
  store: (tx: RuntimeTransaction, value: T) => Promise<unknown>,
): Promise<FundMarket["priceStatus"]> {
  if (!load) return "unconfigured";
  const key = and(eq(fundRefresh.isin, isin), eq(fundRefresh.feed, feed));
  // Claim before network I/O. Failed attempts also count towards the monthly API limit.
  const interval = (feed === "prices" ? 1 : 8) * day;
  const retryAt = new Date(now.getTime() + interval);
  const claim = { retryAt, state: "refreshing" as const };
  const [claimed] = await db
    .insert(fundRefresh)
    .values({ isin, feed, ...claim })
    .onConflictDoUpdate({
      target: [fundRefresh.isin, fundRefresh.feed],
      set: claim,
      setWhere: lte(fundRefresh.retryAt, now),
    })
    .returning();
  if (!claimed) {
    const [existing] = await db.select().from(fundRefresh).where(key);
    // An interrupted request can leave a claim behind. Keep its quota reservation.
    if (existing?.state === "refreshing" && now.getTime() - (existing.retryAt.getTime() - interval) > 60_000)
      return "unavailable";
    return existing?.state ?? "unavailable";
  }
  const reservation = and(key, eq(fundRefresh.retryAt, retryAt), eq(fundRefresh.state, "refreshing"));
  try {
    const value = await load();
    return await db.transaction(async (tx) => {
      // The conditional update locks this reservation until the cache write
      // commits. If the write fails, the status change rolls back with it.
      const [owned] = await tx.update(fundRefresh).set({ state: "available" })
        .where(reservation).returning({ state: fundRefresh.state });
      if (!owned) return "unavailable" as const;
      await store(tx, value);
      return "available" as const;
    });
  } catch {
    // Do not log request URLs, which may contain provider credentials.
    await db.update(fundRefresh).set({ state: "unavailable" }).where(reservation);
    return "unavailable";
  }
}

export async function loadFundMarket(
  db: RuntimeDatabase,
  shareClass: Isin,
  subscriber: string,
  providers: Providers,
  now: Date,
): Promise<FundMarket> {
  // The legacy cache uses the ISIN as a text key. Namespace all three tables
  // together so a changed subscriber or an older build cannot read these quotes.
  if (!subscriber) throw new Error("Market data needs a subscriber");
  const isin = `${subscriber}:${shareClass}`;
  const [priceStatus, holdingsStatus] = await Promise.all([
    refresh(db, isin, "prices", now, providers.prices, async (tx, prices) => {
      await tx
        .insert(fundPrice)
        .values(FundMarketSchema.shape.prices.nonempty().parse(prices).map((row) => ({ isin, ...row })))
        .onConflictDoUpdate({
          target: [fundPrice.isin, fundPrice.date],
          set: { price: sql`excluded.price` },
        });
    }),
    refresh(db, isin, "holdings", now, providers.holdings, (tx, value) => storeWeights(tx, isin, value)),
  ]);
  const latest = db
    .select({ date: fundWeight.date })
    .from(fundWeight)
    .where(eq(fundWeight.isin, isin))
    .orderBy(desc(fundWeight.date))
    .limit(1);
  const rows = await db
    .select()
    .from(fundWeight)
    .where(and(eq(fundWeight.isin, isin), eq(fundWeight.date, latest)))
    .orderBy(fundWeight.ordinal);
  const prices = await db
    .select({ date: fundPrice.date, price: fundPrice.price })
    .from(fundPrice)
    .where(eq(fundPrice.isin, isin))
    .orderBy(desc(fundPrice.date))
    .limit(10000);
  return {
    isin: shareClass,
    priceStatus,
    holdingsStatus,
    prices: prices.toReversed(),
    holdingsDate: rows[0]?.date ?? null,
    weights: rows.map(({ dimension, label, weight }) => ({ dimension, label, weight })),
  };
}
