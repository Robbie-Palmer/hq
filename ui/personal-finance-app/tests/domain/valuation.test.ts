import { describe, expect, it } from "vitest";
import {
  type AssetTrackerData,
  AssetTrackerDataSchema,
  buildRepository,
  getAllAccountSummaries,
  getNetWorthTimeSeries,
  getPortfolioFinancialIndependence,
  valuePortfolioAtDate,
} from "@/personal-finance-app/domain";

import { forecastReview, rankCorrections } from "../../domain/dataQuality";

const source = { kind: "manual" as const, id: "test-entry" };

function mixedCurrencyData(): AssetTrackerData {
  return AssetTrackerDataSchema.parse({
    accounts: [
      {
        id: "cash-gbp",
        name: "Cash",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
      {
        id: "broker-usd",
        name: "US brokerage",
        provider: "Broker",
        currency: "USD",
        assetType: "stocks",
        expectedAnnualReturn: 0.07,
        createdAt: "2025-01-01",
      },
    ],
    snapshots: [{ accountId: "cash-gbp", date: "2025-01-10", balance: 1_000 }],
    instruments: [
      {
        id: "fund-usd",
        symbol: "FUND",
        name: "US fund",
        currency: "USD",
      },
    ],
    holdingObservations: [
      {
        id: "holding-1",
        accountId: "broker-usd",
        instrumentId: "fund-usd",
        quantity: 10,
        validAt: "2025-01-10",
        acceptedAt: "2025-01-10T12:00:00Z",
        source,
      },
    ],
    priceObservations: [
      {
        id: "price-1",
        instrumentId: "fund-usd",
        currency: "USD",
        price: 100,
        validAt: "2025-01-10",
        acceptedAt: "2025-01-10T12:00:00Z",
        source,
      },
    ],
    exchangeRateObservations: [
      {
        id: "fx-1",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.8,
        validAt: "2025-01-10",
        acceptedAt: "2025-02-01T12:00:00Z",
        source,
      },
    ],
    settings: {
      expectedAnnualInflation: 0.025,
      withdrawalRate: 0.04,
      baseCurrency: "GBP",
      valuationMaxAgeDays: 7,
    },
  });
}

function reviewAt(data: AssetTrackerData, today: string) {
  const repository = buildRepository(data);
  const date = "2025-01-10";
  return forecastReview({
    repository,
    today,
    household: data.household,
    ownership: data.ownership,
    valuation: valuePortfolioAtDate(repository, date),
    fi: getPortfolioFinancialIndependence(repository, date),
  });
}

it("checks the actual price date and ranks older holdings in the reporting currency", () => {
  const data = mixedCurrencyData();
  const price = data.priceObservations?.[0];
  if (!price) throw new Error("Expected a price");
  price.validAt = "2025-01-09";
  data.snapshots.push({
    accountId: "broker-usd",
    date: "2025-01-10",
    balance: 5000,
  });
  expect(reviewAt(data, "2025-04-09").balances).toEqual([]);
  const review = reviewAt(data, "2025-04-10");
  expect(review.balances).toMatchObject([
    { id: "broker-usd", date: "2025-01-09", value: 800, days: 91 },
  ]);
  expect(rankCorrections(review, -10, 100)).toContainEqual(
    expect.objectContaining({
      key: "account-broker-usd",
      gap: 80,
      change: { kind: "balance", accountId: "broker-usd", amount: 720 },
    }),
  );
});

it("uses the oldest contributing price even when another fund is priced more recently", () => {
  const data = mixedCurrencyData();
  const holding = data.holdingObservations?.[0];
  const price = data.priceObservations?.[0];
  const instrument = data.instruments?.[0];
  if (!holding || !price || !instrument)
    throw new Error("Expected a priced holding");
  const instrumentId = "second-fund";
  data.instruments = [
    instrument,
    { ...instrument, id: instrumentId, symbol: "SECOND" },
  ];
  data.holdingObservations = [
    holding,
    { ...holding, id: "holding-2", instrumentId },
  ];
  data.priceObservations = [
    price,
    { ...price, id: "price-2", instrumentId, validAt: "2025-01-06" },
  ];
  expect(reviewAt(data, "2025-04-10").balances).toMatchObject([
    { id: "broker-usd", date: "2025-01-06", value: 1600, days: 94 },
  ]);
});

it("distinguishes zero holdings from an unpriced holding", () => {
  const data = mixedCurrencyData();
  data.priceObservations = [];
  expect(reviewAt(data, "2025-01-10").balances).toMatchObject([
    { id: "broker-usd", value: null, issues: ["missing_price"] },
  ]);
  const holding = data.holdingObservations?.[0];
  if (!holding) throw new Error("Expected a holding");
  holding.quantity = 0;
  expect(reviewAt(data, "2025-01-10").balances).toEqual([]);
});

describe("portfolio valuation", () => {
  it("values GBP cash and USD quantities in one explicit base currency", () => {
    const valuation = valuePortfolioAtDate(
      buildRepository(mixedCurrencyData()),
      "2025-01-10",
    );

    expect(valuation.baseCurrency).toBe("GBP");
    expect(valuation.total).toBe(1_800);
    expect(valuation.byAccount.get("broker-usd")?.nativeValue).toBe(1_000);
  });

  it("keeps account values native while household views use the base currency", () => {
    const repository = buildRepository(mixedCurrencyData());

    const brokerage = getAllAccountSummaries(repository).find(
      (account) => account.id === "broker-usd",
    );
    const netWorth = getNetWorthTimeSeries(repository).at(-1);
    const financialIndependence = getPortfolioFinancialIndependence(
      repository,
      "2026-01-01",
    );

    expect(brokerage?.latestBalance).toBe(1_000);
    expect(brokerage?.currency).toBe("USD");
    expect(netWorth?.["US brokerage"]).toBe(800);
    expect(netWorth?.total).toBe(1_800);
    expect(financialIndependence.runway.liquid.balance).toBe(1_800);
    expect(financialIndependence.runway.total.balance).toBe(1_800);
  });

  it("can value the same observations in USD through the inverse rate", () => {
    const data = mixedCurrencyData();
    data.settings.baseCurrency = "USD";

    const valuation = valuePortfolioAtDate(buildRepository(data), "2025-01-10");

    expect(valuation.baseCurrency).toBe("USD");
    expect(valuation.total).toBe(2_250);
  });

  it("keeps late rates out of an earlier as-known view", () => {
    const repository = buildRepository(mixedCurrencyData());

    const beforeRate = valuePortfolioAtDate(
      repository,
      "2025-01-10",
      "2025-01-15T00:00:00Z",
    );
    const afterRate = valuePortfolioAtDate(
      repository,
      "2025-01-10",
      "2025-02-02T00:00:00Z",
    );

    expect(beforeRate.total).toBeNull();
    expect(beforeRate.issues).toMatchObject([
      { kind: "missing_exchange_rate", accountId: "broker-usd" },
    ]);
    expect(afterRate.total).toBe(1_800);
  });

  it("applies a correction without rewriting the earlier as-known result", () => {
    const data = mixedCurrencyData();
    data.exchangeRateObservations?.push({
      id: "fx-2",
      fromCurrency: "USD",
      toCurrency: "GBP",
      rate: 0.75,
      validAt: "2025-01-10",
      acceptedAt: "2025-02-03T12:00:00Z",
      source,
      correctsId: "fx-1",
    });
    const repository = buildRepository(data);

    const original = valuePortfolioAtDate(
      repository,
      "2025-01-10",
      "2025-02-02T00:00:00Z",
    );
    const corrected = valuePortfolioAtDate(repository, "2025-01-10");

    expect(original.total).toBe(1_800);
    expect(corrected.total).toBe(1_750);
    expect(valuePortfolioAtDate(repository, "2025-01-10")).toEqual(corrected);
  });

  it("returns an actionable stale-rate state instead of carrying a rate", () => {
    const data = mixedCurrencyData();
    const price = data.priceObservations?.[0];
    if (price == null) throw new Error("Missing price fixture");
    price.validAt = "2025-01-20";
    price.acceptedAt = "2025-01-20T12:00:00Z";
    const valuation = valuePortfolioAtDate(buildRepository(data), "2025-01-20");

    expect(valuation.total).toBeNull();
    expect(valuation.partialTotal).toBe(1_000);
    expect(valuation.issues).toMatchObject([
      {
        kind: "stale_exchange_rate",
        accountId: "broker-usd",
        instrumentId: "fund-usd",
        observedAt: "2025-01-10",
      },
    ]);
  });

  it("never uses an executable quote to restate historical worth", () => {
    const data = mixedCurrencyData();
    const reference = data.exchangeRateObservations?.[0];
    if (reference == null) throw new Error("Missing exchange-rate fixture");
    reference.rateClass = "executable";

    const valuation = valuePortfolioAtDate(buildRepository(data), "2025-01-10");

    expect(valuation.total).toBeNull();
    expect(valuation.issues).toMatchObject([
      { kind: "missing_exchange_rate", accountId: "broker-usd" },
    ]);
  });

  it("does not include an account after its closing date", () => {
    const data = mixedCurrencyData();
    const brokerage = data.accounts.find(
      (account) => account.id === "broker-usd",
    );
    if (brokerage == null) throw new Error("Missing brokerage fixture");
    brokerage.closedAt = "2025-01-10";

    const valuation = valuePortfolioAtDate(buildRepository(data), "2025-01-10");

    expect(valuation.total).toBe(1_000);
    expect(valuation.byAccount.has("broker-usd")).toBe(false);
  });
});
