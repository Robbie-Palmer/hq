import { FundIsin } from "personal-finance-contracts/fund-market";
import { createRuntimeDatabase, closeRuntimeDatabase } from "personal-finance-data";
import { fundMarket } from "./fund-market";
import { type Bindings, createRuntimeApp } from "./runtime";

export const app = createRuntimeApp();

type RefreshBindings = Pick<
  Bindings,
  "FUND_MARKET_USER_ID" | "EODHD_API_TOKEN" | "FUNDFACTS_API_KEY" | "HYPERDRIVE" | "DATABASE_URL"
>;

async function refreshMarket(env: RefreshBindings) {
  if (!env.FUND_MARKET_USER_ID || (!env.FUNDFACTS_API_KEY && !env.EODHD_API_TOKEN)) return;
  const { db, client } = createRuntimeDatabase(env);
  try {
    // Scheduled and interactive reads use the same durable provider quotas.
    for (const isin of FundIsin.options) {
      const result = await fundMarket(db, isin, env);
      if (result.priceStatus === "unavailable" || result.holdingsStatus === "unavailable")
        console.warn("Fund refresh unavailable", result.isin, result.priceStatus, result.holdingsStatus);
    }
  } finally {
    await closeRuntimeDatabase(client);
  }
}

export default {
  fetch: app.fetch,
  scheduled: (_event: unknown, env: RefreshBindings) => refreshMarket(env),
};
