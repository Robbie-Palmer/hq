import { sp500Tracker } from "personal-finance-contracts/fund-market";
import { loadFundMarket } from "personal-finance-data";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fundMarket, parseHoldings, parsePrices } from "../src/fund-market";

const isin = "GB00BD3RZ582";
const day = "2026-12-14";
const data = {
  dataAsOf: day,
  holdingsBasis: "portfolio",
  topHoldings: [{ name: "Example", weight: 5 }],
  geography: [{ label: "UK", weight: 3 }],
  sector: [{ label: "Technology", weight: 30 }],
};
describe("fund feeds", () => {
  it("uses unadjusted prices and rejects duplicate, invalid and out of range quotes", () => {
    const row = { date: day, close: 251.11, adjusted_close: 200 };
    expect(parsePrices([row], day, day)).toEqual([{ date: day, price: 251.11 }]);
    for (const rows of [[row, row], [{ ...row, close: 0 }], [{ ...row, date: "2026-12-15" }], []])
      expect(() => parsePrices(rows, day, day)).toThrow();
  });
  it("keeps disclosed percentages separate and excludes synthetic collateral", () => {
    expect(parseHoldings({ isin, data }, isin, day).weights).toEqual([
      { dimension: "holding", label: "Example", weight: 0.05 },
      { dimension: "country", label: "UK", weight: 0.03 },
      { dimension: "sector", label: "Technology", weight: 0.3 },
    ]);
    const synthetic = {
      ...data,
      holdingsBasis: "substituteBasket",
      indexTopHoldings: [{ name: "Underlying", weight: 2 }],
    };
    expect(parseHoldings({ isin, data: synthetic }, isin, day).weights[0]?.label).toBe("Underlying");
  });
  it.each([
    { isin: "wrong", data },
    { isin, data, demo: true },
    { isin, data: { ...data, dataAsOf: "2026-12-15" } },
    {
      isin,
      data: {
        ...data,
        sector: [
          { label: "A", weight: 60 },
          { label: "B", weight: 50 },
        ],
      },
    },
  ])("rejects invalid factsheets %#", (raw) => expect(() => parseHoldings(raw, isin, day)).toThrow());
});

vi.mock("personal-finance-data", () => ({ loadFundMarket: vi.fn() }));

describe("private provider requests", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function providers(share: Parameters<typeof fundMarket>[1] = isin) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(day));
    fundMarket({} as never, share, {
      FUND_MARKET_USER_ID: "subscriber", EODHD_API_TOKEN: "price-key", FUNDFACTS_API_KEY: "facts-key",
    });
    const call = vi.mocked(loadFundMarket).mock.calls[0]!;
    expect(call[2]).toBe("subscriber");
    return call[3];
  }

  it("sends each provider only its own key and validates both responses", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json([{ date: day, close: 123.45 }]))
      .mockResolvedValueOnce(Response.json({ isin, data }));
    vi.stubGlobal("fetch", request);
    const feeds = providers();
    expect(await feeds.prices!()).toEqual([{ date: day, price: 123.45 }]);
    expect(await feeds.holdings!()).toMatchObject({ date: day, weights: parseHoldings({ isin, data }, isin, day).weights });
    const [[price, options], [facts, auth]] = request.mock.calls as [[URL, RequestInit], [URL, RequestInit]];
    expect(price.hostname).toBe("eodhd.com");
    expect(price.searchParams.get("api_token")).toBe("price-key");
    expect(options.headers).toBeUndefined();
    expect(facts.href).toBe("https://fundfactsapi.com/api/v1/funds/" + isin);
    expect(auth.headers).toEqual({ Authorization: "Bearer facts-key" });
    expect([options.redirect, auth.redirect]).toEqual(["error", "error"]);
  });

  it.each([
    [() => new Response("error", { status: 503 }), "unavailable"],
    [() => new Response(null), "unavailable"],
    [() => new Response("x".repeat(4_194_305)), "Oversized"],
  ] as const)("rejects unusable benchmark prices %# without requesting holdings", async (response, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const feeds = providers(sp500Tracker.isin);
    expect(feeds.holdings).toBeUndefined();
    await expect(feeds.prices!()).rejects.toThrow(message);
  });
});
