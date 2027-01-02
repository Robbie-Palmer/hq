import { describe, expect, it } from "vitest";
import type { AssetTrackerData } from "@/personal-finance-app/domain/assetTrackerData";
import {
  buildAccountReadModels,
  getAccountDetail,
  getAllAccountDetails,
  getAllAccountSummaries,
  getAssetAllocationTimeSeries,
  getDiversification,
  getLatestPortfolioValuation,
  getNetWorthTimeSeries,
  getPortfolioAnnualReturn,
  getPortfolioContributionTimeSeries,
  getPortfolioPositionSummary,
  getTotalByAssetType,
} from "@/personal-finance-app/domain/assetTrackerQueries";
import { buildRepository } from "@/personal-finance-app/domain/assetTrackerRepository";
import { defaultHouseholdFields } from "@/personal-finance-app/domain/household";
import {
  applyImportAccountHistory,
  applyRecordTransfer,
} from "../../domain/assetTrackerCommands";
import {
  getInvestmentPerformance,
  summarizePerformance,
} from "../../domain/historicalPerformance";
import { reconcilePortfolio } from "../../domain/portfolioReconciliation";
import { wealthBridge } from "../../domain/wealthAttribution";

function homeData(): AssetTrackerData {
  return {
    ...defaultHouseholdFields(),
    accounts: [
      {
        id: "home",
        name: "Home",
        provider: "Owned",
        currency: "GBP",
        assetType: "property",
        expectedAnnualReturn: 0.03,
        createdAt: "2023-01-01",
      },
      {
        id: "mortgage",
        name: "Mortgage",
        provider: "Nationwide",
        currency: "GBP",
        assetType: "mortgage",
        expectedAnnualReturn: 0.0425,
        linkedAccountId: "home",
        createdAt: "2023-01-01",
      },
      {
        id: "card",
        name: "Credit Card",
        provider: "Amex",
        currency: "GBP",
        assetType: "debt",
        expectedAnnualReturn: 0.249,
        createdAt: "2023-01-01",
      },
    ],
    snapshots: [
      { accountId: "home", date: "2024-01-01", balance: 300000 },
      { accountId: "mortgage", date: "2024-01-01", balance: -210000 },
      { accountId: "card", date: "2024-01-01", balance: -2000 },
    ],
    capitalFlows: [],
    incomeHistory: [],
    salaryHistory: [],
    transfers: [],
    recurringFlows: [],
    plannedExpenditures: [],
    planningCases: [],
    futureCashFlows: [],
    forecastAssumptionSets: [],
    settings: {
      expectedAnnualInflation: 0.025,
      withdrawalRate: 0.04,
      baseCurrency: "GBP",
      valuationMaxAgeDays: 7,
    },
  };
}

function mixedCurrencyData(): AssetTrackerData {
  const source = { kind: "manual" as const, id: "test" };
  return {
    ...defaultHouseholdFields(),
    accounts: [
      {
        id: "cash-gbp",
        name: "GBP cash",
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
        expectedAnnualReturn: 0.05,
        createdAt: "2025-01-01",
      },
    ],
    snapshots: [
      { accountId: "cash-gbp", date: "2025-01-01", balance: 1_000 },
      { accountId: "cash-gbp", date: "2025-01-31", balance: 1_100 },
    ],
    capitalFlows: [
      { accountId: "broker-usd", date: "2025-01-10", amount: 100 },
    ],
    incomeHistory: [],
    salaryHistory: [],
    transfers: [
      {
        id: "usd-income",
        date: "2025-01-15",
        toAccountId: "broker-usd",
        amount: 50,
        toAmount: 50,
      },
      {
        id: "gbp-spending",
        date: "2025-01-20",
        fromAccountId: "cash-gbp",
        amount: 20,
      },
      {
        id: "internal",
        date: "2025-01-25",
        fromAccountId: "cash-gbp",
        toAccountId: "broker-usd",
        amount: 80,
        fromAmount: 80,
        toAmount: 100,
      },
    ],
    recurringFlows: [],
    plannedExpenditures: [],
    planningCases: [],
    futureCashFlows: [],
    forecastAssumptionSets: [],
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
        id: "holding-start",
        accountId: "broker-usd",
        instrumentId: "fund-usd",
        quantity: 10,
        validAt: "2025-01-01",
        acceptedAt: "2025-01-01T12:00:00Z",
        source,
      },
    ],
    priceObservations: [
      {
        id: "price-start",
        instrumentId: "fund-usd",
        currency: "USD",
        price: 90,
        validAt: "2025-01-01",
        acceptedAt: "2025-01-01T12:00:00Z",
        source,
      },
      {
        id: "price-end",
        instrumentId: "fund-usd",
        currency: "USD",
        price: 100,
        validAt: "2025-01-31",
        acceptedAt: "2025-01-31T12:00:00Z",
        source,
      },
    ],
    exchangeRateObservations: [
      {
        id: "usd-gbp",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.8,
        validAt: "2025-01-01",
        acceptedAt: "2025-01-01T12:00:00Z",
        source,
      },
    ],
    settings: {
      expectedAnnualInflation: 0.025,
      withdrawalRate: 0.04,
      baseCurrency: "GBP",
      valuationMaxAgeDays: 60,
    },
  };
}

describe("multi-currency portfolio queries", () => {
  it("builds valued account summaries and details from one read model", () => {
    const models = buildAccountReadModels(buildRepository(mixedCurrencyData()));
    const summary = models.summaries.find(
      (account) => account.id === "broker-usd",
    );
    const detail = models.detailsById.get("broker-usd");

    expect(summary?.latestBalance).toBe(1_000);
    expect(detail?.latestBalance).toBe(summary?.latestBalance);
    expect(detail?.latestSnapshotDate).toBe(summary?.latestSnapshotDate);
    expect(detail).toBe(
      models.details.find((account) => account.id === "broker-usd"),
    );
  });

  it("uses valued holdings and converted flows across every household query", () => {
    const repository = buildRepository(mixedCurrencyData());

    expect(getAllAccountSummaries(repository)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "broker-usd",
          latestBalance: 1_000,
          latestSnapshotDate: "2025-01-31",
        }),
      ]),
    );
    expect(getAccountDetail(repository, "broker-usd")).toMatchObject({
      latestBalance: 1_000,
      latestSnapshotDate: "2025-01-31",
    });
    expect(getAllAccountDetails(repository)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "broker-usd", latestBalance: 1_000 }),
      ]),
    );
    expect(getLatestPortfolioValuation(repository)?.total).toBe(1_900);
    expect(getPortfolioPositionSummary(repository)).toEqual({
      date: "2025-01-31",
      grossAssets: 1_900,
      liabilities: 0,
      liquidAssets: 1_900,
      netWorth: 1_900,
    });
    expect(getNetWorthTimeSeries(repository).at(-1)).toMatchObject({
      "GBP cash": 1_100,
      "US brokerage": 800,
      total: 1_900,
    });
    expect(getPortfolioContributionTimeSeries(repository)).toEqual([
      { date: "2025-01-10", contributedCapital: 80 },
      { date: "2025-01-15", contributedCapital: 120 },
      { date: "2025-01-20", contributedCapital: 100 },
    ]);
    expect(getAssetAllocationTimeSeries(repository).at(-1)).toMatchObject({
      cash: 1_100 / 1_900,
      stocks: 800 / 1_900,
      totalAssets: 1_900,
    });
    expect(getTotalByAssetType(repository)).toEqual(
      expect.arrayContaining([
        { assetType: "cash", total: 1_100 },
        { assetType: "stocks", total: 800 },
      ]),
    );
    expect(getPortfolioAnnualReturn(repository)).not.toBeNull();
  });

  it("withholds derived totals when a required exchange rate is missing", () => {
    const data = mixedCurrencyData();
    data.exchangeRateObservations = [];
    const repository = buildRepository(data);

    expect(getLatestPortfolioValuation(repository)?.total).toBeNull();
    expect(getPortfolioPositionSummary(repository)).toBeNull();
    expect(getPortfolioContributionTimeSeries(repository)).toEqual([]);
    expect(getAssetAllocationTimeSeries(repository)).toEqual([]);
    expect(getTotalByAssetType(repository)).toEqual([]);
    expect(getPortfolioAnnualReturn(repository)).toBeNull();
  });
});

it("excludes recorded deposits and withdrawals from annual growth", () => {
  const data = homeData();
  data.snapshots.push({
    accountId: "home",
    date: "2025-01-01",
    balance: 310000,
  });
  data.capitalFlows = [
    { accountId: "home", date: "2024-02-01", amount: 12000, kind: "external" },
    { accountId: "home", date: "2024-09-01", amount: -2000, kind: "external" },
  ];
  expect(getPortfolioAnnualReturn(buildRepository(data))).toBeCloseTo(0, 6);
});

describe("getPortfolioPositionSummary", () => {
  it("keeps gross property value and linked debt separate", () => {
    expect(getPortfolioPositionSummary(buildRepository(homeData()))).toEqual({
      date: "2024-01-01",
      grossAssets: 300_000,
      liabilities: 212_000,
      liquidAssets: 0,
      netWorth: 88_000,
    });
  });
});

describe("cash-inclusive investment performance", () => {
  function investmentData(): AssetTrackerData {
    return {
      ...homeData(),
      accounts: [
        {
          id: "fund",
          name: "Fund",
          assetType: "stocks",
          currency: "GBP",
          provider: "Broker",
          expectedAnnualReturn: 0,
          createdAt: "2023-12-31",
        },
      ],
      snapshots: [{ accountId: "fund", date: "2023-12-31", balance: 1000 }],
    };
  }

  it.each(["2024-01-26", "2024-02-26"])(
    "keeps payday gains through %s when later balances are recorded",
    (end) => {
      const data = investmentData();
      const start = "2024-01-12";
      const after = `${end.slice(0, 7)}-28`;
      data.snapshots = [
        { accountId: "fund", date: start, balance: 1000 },
        { accountId: "fund", date: "2024-01-16", balance: 1100 },
        { accountId: "fund", date: end, balance: 1175 },
        { accountId: "fund", date: after, balance: 2000 },
      ];
      data.incomeHistory = [start, end].map((date) => ({
        date,
        amount: 300,
        currency: "GBP",
      }));
      data.capitalFlows = [
        { accountId: "fund", date: "2024-01-16", amount: 100 },
        { accountId: "fund", date: end, amount: 50 },
        { accountId: "fund", date: after, amount: 825 },
      ];
      const repository = buildRepository(data);
      const periods = reconcilePortfolio(repository);
      expect(periods).toMatchObject([
        {
          startDate: start,
          endDate: end,
          personalCapitalFlow: 150,
          valuationGain: 25,
        },
      ]);
      const groups = getInvestmentPerformance(repository, "observed");
      const bridge = wealthBridge(
        periods,
        getNetWorthTimeSeries(repository),
        groups,
        "GBP",
      );
      expect(
        bridge?.rows.find((row) => row.label === "Investment gains")?.amount,
      ).toBe(25);
      expect(
        bridge?.rows.find((row) => row.label === "Unattributed")?.amount,
      ).toBe(0);
      const monthly = getInvestmentPerformance(repository).find(
        (group) => group.group === "stocks",
      );
      expect(monthly?.balances.map((row) => row.date)).toEqual(
        end.startsWith("2024-01") ? [] : ["2024-01-16", after],
      );
    },
  );

  it("counts a recorded deposit once when the monthly statement includes it", () => {
    const deposit = applyRecordTransfer(investmentData(), {
      date: "2024-01-15",
      toAccountId: "fund",
      amount: 100,
    });
    const data = applyImportAccountHistory(deposit, {
      accountId: "fund",
      balances: [{ date: "2024-01-31", value: 1100 }],
      capitalFlows: [{ date: "2024-01-31", value: 100 }],
    });
    const groups = getInvestmentPerformance(buildRepository(data));
    expect(groups.map(({ group }) => group)).toEqual(["financial", "stocks"]);
    for (const group of groups) {
      expect(group.points.at(-1)?.totalReturn).toBe(0);
      expect(group.externalFlows).toEqual([
        { date: "2024-01-15", amount: 100 },
      ]);
    }
  });

  it("retains transfer dates and only adds the outstanding net contribution at the statement date", () => {
    const deposit = applyRecordTransfer(investmentData(), {
      date: "2024-01-15",
      toAccountId: "fund",
      amount: 100,
    });
    const withdrawal = applyRecordTransfer(deposit, {
      date: "2024-01-24",
      fromAccountId: "fund",
      amount: 30,
    });
    const data = applyImportAccountHistory(withdrawal, {
      accountId: "fund",
      balances: [{ date: "2024-01-31", value: 1120 }],
      capitalFlows: [{ date: "2024-01-31", value: 120 }],
    });
    const [group] = getInvestmentPerformance(buildRepository(data));
    expect(group?.externalFlows).toEqual([
      { date: "2024-01-15", amount: 100 },
      { date: "2024-01-24", amount: -30 },
      { date: "2024-01-31", amount: 50 },
    ]);
    expect(group?.points.at(-1)?.totalReturn).toBe(0);
  });

  it("includes same-day fees as costs when a statement nets several transfers", () => {
    const date = "2024-01-15";
    const deposit = applyRecordTransfer(investmentData(), {
      date,
      toAccountId: "fund",
      amount: 100.29,
    });
    const paid = applyRecordTransfer(deposit, {
      date,
      fromAccountId: "fund",
      amount: 40.1,
      feeAmount: 2,
    });
    const imported = applyImportAccountHistory(paid, {
      accountId: "fund",
      balances: [{ date: "2024-01-31", value: 1058.19 }],
      capitalFlows: [{ date: "2024-01-31", value: 60.19 }],
    });
    const [group] = getInvestmentPerformance(buildRepository(imported));
    expect(group?.externalFlows).toEqual([
      { date, amount: 100.29 },
      { date, amount: -40.1 },
    ]);
    expect(group?.points.at(-1)?.totalReturn).toBeCloseTo(
      -2 / (1000 + (60.19 * 16) / 31),
      8,
    );
  });

  it("does not carry a transfer past a manual valuation on the same day", () => {
    const date = "2024-01-15";
    const deposit = applyRecordTransfer(investmentData(), {
      date,
      toAccountId: "fund",
      amount: 100,
    });
    const imported = applyImportAccountHistory(deposit, {
      accountId: "fund",
      balances: [
        { date, value: 1110 },
        { date: "2024-01-31", value: 1160 },
      ],
      capitalFlows: [{ date: "2024-01-31", value: 50 }],
    });
    const [group] = getInvestmentPerformance(buildRepository(imported));
    expect(group?.externalFlows).toEqual([
      { date, amount: 100 },
      { date: "2024-01-31", amount: 50 },
    ]);
  });

  it("keeps an earlier transfer separate when a closing balance intervenes", () => {
    const deposit = applyRecordTransfer(investmentData(), {
      date: "2024-01-15",
      toAccountId: "fund",
      amount: 100,
    });
    const data = applyImportAccountHistory(deposit, {
      accountId: "fund",
      balances: [
        { date: "2024-01-31", value: 1100 },
        { date: "2024-02-29", value: 1200 },
      ],
      capitalFlows: [{ date: "2024-02-29", value: 100 }],
    });
    const [group] = getInvestmentPerformance(buildRepository(data));
    expect(group?.externalFlows).toEqual([
      { date: "2024-01-15", amount: 100 },
      { date: "2024-02-29", amount: 100 },
    ]);
    expect(group?.points.at(-1)?.totalReturn).toBe(0);
  });

  it("orders unsorted observations across accounts and preserves the source history", () => {
    const data = homeData();
    data.accounts = ["fund", "bond"].map((id) => ({
      id,
      name: id,
      provider: "Broker",
      assetType: id === "fund" ? "stocks" : "bonds",
      currency: "GBP",
      createdAt: "2023-01-01",
      expectedAnnualReturn: 0,
    }));
    data.snapshots = [
      { accountId: "fund", date: "2024-01-31", balance: 110 },
      { accountId: "bond", date: "2023-12-31", balance: 100 },
      { accountId: "bond", date: "2024-01-31", balance: 90 },
      { accountId: "fund", date: "2023-12-31", balance: 100 },
    ];
    const repository = buildRepository(data);
    const original = [...repository.snapshots];
    const groups = getInvestmentPerformance(repository);
    const portfolio = groups.find((g) => g.group === "financial");
    expect(portfolio?.points).toEqual([
      { date: "2023-12-31", totalReturn: 0 },
      { date: "2024-01-31", totalReturn: 0 },
    ]);
    expect(repository.snapshots).toEqual(original);
    expect(summarizePerformance(portfolio?.points ?? [], "USD")).toMatchObject({
      annualized: false,
      nominal: 0,
      real: null,
    });
  });
  it("ignores prices before acquisition and treats one month as a single checkpoint", () => {
    const data = mixedCurrencyData();
    data.priceObservations?.push({
      id: "past",
      instrumentId: "fund-usd",
      currency: "USD",
      price: 70,
      validAt: "2024-12-01",
      acceptedAt: "2024-12-01T12:00:00Z",
      source: { kind: "manual", id: "test" },
    });
    const groups = getInvestmentPerformance(buildRepository(data));
    expect(groups.find((g) => g.group === "stocks")).toMatchObject({
      accountCount: 0,
      excludedAccountCount: 1,
      points: [],
    });
    expect(
      groups.find((g) => g.group === "financial")?.excludedAccountCount,
    ).toBe(2);
  });
  it("uses holding quantities and exchange rates on each date and refuses unpriced flows", () => {
    const data = mixedCurrencyData();
    data.capitalFlows = [];
    data.transfers = [];
    data.priceObservations?.push({
      id: "later",
      instrumentId: "fund-usd",
      currency: "USD",
      price: 110,
      validAt: "2025-02-28",
      acceptedAt: "2025-02-28T12:00:00Z",
      source: { kind: "manual", id: "test" },
    });
    const stocks = () =>
      getInvestmentPerformance(buildRepository(data)).find(
        (g) => g.group === "stocks",
      );
    expect(stocks()?.balances).toEqual([
      { date: "2025-01-31", balance: 800 },
      { date: "2025-02-28", balance: 880 },
    ]);
    expect(stocks()?.points.at(-1)?.totalReturn).toBeCloseTo(0.1);
    data.settings.valuationMaxAgeDays = 31;
    data.exchangeRateObservations?.push({
      id: "later-fx",
      fromCurrency: "USD",
      toCurrency: "GBP",
      rate: 0.75,
      validAt: "2025-02-28",
      acceptedAt: "2025-02-28T12:00:00Z",
      source: { kind: "manual", id: "test" },
    });
    expect(stocks()?.balances.at(-1)?.balance).toBe(825);
    data.capitalFlows = [
      { accountId: "broker-usd", date: "2025-02-17", amount: 40 },
    ];
    expect(stocks()?.points).toEqual([]);
  });
  it("keeps historical performance when an account closes and its balance transfers", () => {
    const data = homeData();
    const opened = "2024-01-01";
    const closed = "2024-06-01";
    const end = "2025-01-01";
    data.accounts = ["old", "new"].map((id) => ({
      id,
      name: id,
      provider: "Broker",
      assetType: "stocks",
      currency: "GBP",
      createdAt: opened,
      expectedAnnualReturn: 0,
      ...(id === "old" ? { closedAt: closed } : {}),
    }));
    data.snapshots = [
      { accountId: "old", date: opened, balance: 100 },
      { accountId: "old", date: closed, balance: 0 },
      { accountId: "new", date: opened, balance: 100 },
      { accountId: "new", date: closed, balance: 200 },
      { accountId: "new", date: end, balance: 210 },
    ];
    data.transfers = [
      {
        id: "move",
        fromAccountId: "old",
        toAccountId: "new",
        amount: 100,
        date: closed,
      },
    ];
    data.capitalFlows = [];
    const portfolio = getInvestmentPerformance(buildRepository(data)).find(
      (s) => s.group === "financial",
    );
    expect(portfolio?.externalFlows).toEqual([]);
    expect(portfolio?.points.at(-1)?.totalReturn).toBeCloseTo(0.05);
  });
  it("uses saved cash rates and reconciles transfers across asset groups", () => {
    const data = homeData();
    const start = "2025-01-01";
    const end = "2026-01-01";
    data.accounts = [
      {
        id: "cash",
        name: "Cash",
        provider: "Bank",
        assetType: "cash",
        currency: "GBP",
        createdAt: start,
        expectedAnnualReturn: 0,
      },
      {
        id: "fund",
        name: "Fund",
        provider: "Broker",
        assetType: "stocks",
        currency: "GBP",
        createdAt: start,
        expectedAnnualReturn: 0,
      },
      {
        id: "bond",
        name: "Bond",
        provider: "Broker",
        assetType: "bonds",
        currency: "GBP",
        createdAt: start,
        expectedAnnualReturn: 0,
      },
    ];
    data.snapshots = [
      { accountId: "cash", date: start, balance: 100 },
      { accountId: "fund", date: start, balance: 100 },
      { accountId: "bond", date: end, balance: 1_000 },
      { accountId: "cash", date: end, balance: 85 },
      { accountId: "fund", date: end, balance: 130 },
    ];
    data.transfers = [
      {
        id: "buy",
        fromAccountId: "cash",
        toAccountId: "fund",
        amount: 20,
        date: end,
      },
    ];
    data.capitalFlows = [{ accountId: "fund", date: end, amount: 20 }];
    const groups = getInvestmentPerformance(buildRepository(data));
    const result = (name: string) => groups.find(({ group }) => group === name);
    expect(result("cash")?.points.at(-1)?.totalReturn).toBeCloseTo(0);
    expect(result("stocks")?.points.at(-1)?.totalReturn).toBeCloseTo(0.1);
    expect(result("financial")?.points.at(-1)?.totalReturn).toBeCloseTo(0.05);
    expect(result("financial")?.excludedAccountCount).toBe(1);
    expect(result("bonds")?.points).toEqual([]);
    const performance = summarizePerformance(
      result("financial")?.points ?? [],
      "GBP",
    );
    expect(performance?.real).toBeLessThan(performance?.nominal ?? 0);

    data.transfers[0] = {
      id: "buy",
      fromAccountId: "cash",
      toAccountId: "fund",
      amount: 20,
      date: "2025-07-01",
    };
    data.capitalFlows.push({ accountId: "cash", date: end, amount: -15 });
    const reconciled = getInvestmentPerformance(buildRepository(data));
    expect(
      reconciled.find(({ group }) => group === "cash")?.points.at(-1)
        ?.totalReturn,
    ).toBeCloseTo(0);
    expect(
      reconciled.find(({ group }) => group === "financial")?.points.at(-1)
        ?.totalReturn,
    ).toBeCloseTo(0.05);

    const cash = data.accounts.find(({ id }) => id === "cash");
    if (!cash) throw new Error("Missing cash test account");
    cash.expectedReturnChanges = [{ date: "2026-01-16", rate: 0.12 }];
    data.snapshots.push({
      accountId: "cash",
      date: "2026-02-01",
      balance: 5_000,
    });
    data.snapshots.push({
      accountId: "fund",
      date: "2026-02-01",
      balance: 130,
    });
    const estimatedGroups = getInvestmentPerformance(buildRepository(data));
    const estimatedCash = estimatedGroups.find(({ group }) => group === "cash");
    // A large cash deposit at the closing valuation contributes no return.
    // Only interest from the effective date of the new rate contributes.
    expect(estimatedCash?.includesEstimatedCashInterest).toBe(true);
    expect(estimatedCash?.points.at(-1)?.date).toBe("2026-02-01");
    expect(estimatedCash?.points.at(-1)?.totalReturn).toBeCloseTo(
      1.12 ** (16 / 365.25) - 1,
      4,
    );
    expect(
      estimatedGroups.find(({ group }) => group === "financial")?.points.at(-1)
        ?.totalReturn,
    ).toBeCloseTo(1.05 * (1 + 0.42 / 215) - 1, 4);
  });
});

describe("getTotalByAssetType", () => {
  it("nets a linked mortgage into its property as equity", () => {
    const totals = getTotalByAssetType(buildRepository(homeData()));
    const byType = Object.fromEntries(
      totals.map((t) => [t.assetType, t.total]),
    );

    // Property shows equity (300k − 210k), not gross value, and the mortgage
    // is not double-counted as its own line
    expect(byType.property).toBe(90000);
    expect(byType.mortgage).toBeUndefined();
    // Standalone debt still surfaces as its own negative total
    expect(byType.debt).toBe(-2000);
  });

  it("excludes closed accounts and closed linked mortgages from current totals", () => {
    const data = homeData();
    const mortgage = data.accounts.find((account) => account.id === "mortgage");
    const card = data.accounts.find((account) => account.id === "card");
    if (mortgage == null || card == null) {
      throw new Error("Expected mortgage and card fixtures");
    }
    mortgage.closedAt = "2024-01-01";
    card.closedAt = "2024-01-01";

    const totals = getTotalByAssetType(buildRepository(data));

    expect(totals).toEqual([{ assetType: "property", total: 300_000 }]);
  });
});

describe("getAssetAllocationTimeSeries", () => {
  it("tracks asset-type percentages over time and treats property as home equity", () => {
    const data = homeData();
    data.accounts.push({
      id: "cash",
      name: "Emergency fund",
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2023-01-01",
    });
    data.snapshots.push(
      { accountId: "cash", date: "2024-01-01", balance: 10_000 },
      { accountId: "home", date: "2025-01-01", balance: 320_000 },
      { accountId: "mortgage", date: "2025-01-01", balance: -200_000 },
      { accountId: "cash", date: "2025-01-01", balance: 20_000 },
    );

    const series = getAssetAllocationTimeSeries(buildRepository(data));

    expect(series).toHaveLength(2);
    expect(series[0]).toMatchObject({
      date: "2024-01-01",
      totalAssets: 100_000,
      cash: 0.1,
      property: 0.9,
    });
    expect(series[1]).toMatchObject({
      date: "2025-01-01",
      totalAssets: 140_000,
    });
    expect(series[1]?.cash).toBeCloseTo(1 / 7);
    expect(series[1]?.property).toBeCloseTo(6 / 7);
    expect(series[1]?.debt).toBeUndefined();
    expect(series[1]?.mortgage).toBeUndefined();
  });

  it("removes closed accounts even when a closing-day snapshot is non-zero", () => {
    const data = homeData();
    data.accounts = [
      {
        id: "cash",
        name: "Cash",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2024-01-01",
      },
      {
        id: "stocks",
        name: "Old ISA",
        provider: "Broker",
        currency: "GBP",
        assetType: "stocks",
        expectedAnnualReturn: 0.05,
        createdAt: "2024-01-01",
        closedAt: "2025-01-01",
      },
    ];
    data.snapshots = [
      { accountId: "cash", date: "2024-01-01", balance: 10_000 },
      { accountId: "stocks", date: "2024-01-01", balance: 10_000 },
      { accountId: "cash", date: "2025-01-01", balance: 20_000 },
      { accountId: "stocks", date: "2025-01-01", balance: 10_000 },
    ];

    const series = getAssetAllocationTimeSeries(buildRepository(data));

    expect(series[0]).toMatchObject({ cash: 0.5, stocks: 0.5 });
    expect(series[1]).toMatchObject({ cash: 1, totalAssets: 20_000 });
    expect(series[1]?.stocks).toBeUndefined();
  });

  it("keeps valued allocation points after a linked mortgage closes", () => {
    const data = homeData();
    const mortgage = data.accounts.find((account) => account.id === "mortgage");
    if (mortgage == null) throw new Error("Expected mortgage fixture");
    mortgage.closedAt = "2025-01-01";
    data.accounts.push({
      id: "usd-cash",
      name: "USD cash",
      provider: "Bank",
      currency: "USD",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });
    data.snapshots.push(
      { accountId: "home", date: "2025-01-01", balance: 310_000 },
      { accountId: "mortgage", date: "2025-01-01", balance: -190_000 },
      { accountId: "usd-cash", date: "2025-01-01", balance: 1_000 },
    );
    data.exchangeRateObservations = [
      {
        id: "usd-gbp-2025-01-01",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.8,
        validAt: "2025-01-01",
        acceptedAt: "2025-01-01T12:00:00Z",
        source: { kind: "manual", id: "test" },
      },
    ];

    const point = getAssetAllocationTimeSeries(buildRepository(data)).at(-1);

    expect(point).toMatchObject({
      date: "2025-01-01",
      property: 310_000 / 310_800,
      cash: 800 / 310_800,
      totalAssets: 310_800,
    });
  });
});

describe("getDiversification", () => {
  it("uses valued instruments, cash currency, and net property equity", () => {
    const data = mixedCurrencyData();
    const home = homeData();
    data.accounts.push(...home.accounts);
    data.snapshots.push(...home.snapshots);

    const result = getDiversification(buildRepository(data));

    expect(result).toMatchObject({ date: "2025-01-31", missing: [] });
    expect(result?.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "instrument-fund-usd",
          name: "US fund",
          accountName: "US brokerage",
          accountKey: "account-broker-usd",
          symbol: "FUND",
          amount: 800,
        }),
        expect.objectContaining({
          id: "account-cash-gbp",
          name: "GBP cash",
          cashCurrency: "GBP",
          amount: 1_100,
        }),
        expect.objectContaining({
          id: "account-home",
          name: "Home",
          amount: 90_000,
        }),
      ]),
    );
    expect(result?.sources.some(({ name }) => name === "Mortgage")).toBe(false);
    expect(result?.sources.some(({ name }) => name === "Credit Card")).toBe(
      false,
    );
  });

  it("does not treat a missing linked loan valuation as paid-off debt", () => {
    const data = homeData();
    data.snapshots = data.snapshots.filter(
      ({ accountId }) => accountId !== "mortgage",
    );

    expect(getDiversification(buildRepository(data))).toMatchObject({
      sources: [],
      missing: ["Home"],
    });
  });

  it("retains cash currency when holdings value a cash account", () => {
    const data = mixedCurrencyData();
    const account = data.accounts.find(({ id }) => id === "broker-usd");
    if (account == null) throw new Error("Expected brokerage fixture");
    account.assetType = "cash";

    const source = getDiversification(buildRepository(data))?.sources.find(
      ({ id }) => id === "instrument-fund-usd",
    );

    expect(source).toMatchObject({
      assetType: "cash",
      cashCurrency: "USD",
      amount: 800,
    });
  });
});

describe("getNetWorthTimeSeries", () => {
  it("restates mixed-currency history with as-of evidence", () => {
    const data = homeData();
    data.accounts = [
      {
        id: "gbp-cash",
        name: "GBP cash",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
      {
        id: "usd-cash",
        name: "USD cash",
        provider: "Bank",
        currency: "USD",
        assetType: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-04",
        closedAt: "2025-01-12",
      },
      {
        id: "eur-cash",
        name: "EUR cash",
        provider: "Bank",
        currency: "EUR",
        assetType: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-05",
      },
    ];
    data.snapshots = [
      { accountId: "gbp-cash", date: "2025-01-01", balance: 200 },
      { accountId: "usd-cash", date: "2025-01-05", balance: 100 },
      { accountId: "eur-cash", date: "2025-01-05", balance: 100 },
      { accountId: "gbp-cash", date: "2025-01-12", balance: 220 },
    ];
    data.exchangeRateObservations = [
      {
        id: "usd-gbp-original",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.8,
        validAt: "2025-01-03",
        acceptedAt: "2025-01-03T17:00:00Z",
        source: { kind: "provider", id: "frankfurter", label: "Frankfurter" },
      },
      {
        id: "usd-gbp-correction",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.75,
        validAt: "2025-01-03",
        acceptedAt: "2025-01-06T09:00:00Z",
        correctsId: "usd-gbp-original",
        source: { kind: "provider", id: "frankfurter", label: "Frankfurter" },
        providerObservations: [
          {
            provider: "ECB",
            observedDate: "2025-01-03",
            rate: 0.75,
            carried: true,
            excluded: false,
          },
        ],
      },
      {
        id: "eur-gbp-derived",
        fromCurrency: "EUR",
        toCurrency: "GBP",
        rate: 0.85,
        validAt: "2025-01-03",
        acceptedAt: "2025-01-03T17:00:00Z",
        source: { kind: "reference", id: "derived", label: "ECB via EUR" },
        derivation: {
          method: "triangulated",
          legs: ["eur-usd", "usd-gbp-correction"],
        },
      },
    ];

    const sunday = getNetWorthTimeSeries(buildRepository(data)).find(
      (point) => point.date === "2025-01-05",
    );

    expect(sunday).toMatchObject({
      "GBP cash": 200,
      "USD cash": 75,
      "EUR cash": 85,
      total: 360,
      conversion: {
        targetCurrency: "GBP",
        status: "complete",
      },
    });
    expect(sunday?.conversion?.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: "usd-cash",
          nativeValue: 100,
          nativeCurrency: "USD",
          convertedValue: 75,
          rates: [
            expect.objectContaining({
              observationId: "usd-gbp-correction",
              source: "Frankfurter",
              effectiveDate: "2025-01-03",
              carriedForward: true,
              method: "direct",
            }),
          ],
        }),
        expect.objectContaining({
          accountId: "eur-cash",
          convertedValue: 85,
          rates: [expect.objectContaining({ method: "triangulated" })],
        }),
      ]),
    );
    expect(
      sunday?.conversion?.accounts.some(
        (account) => account.accountId === "usd-cash",
      ),
    ).toBe(true);

    const beforeCreation = getNetWorthTimeSeries(buildRepository(data)).find(
      (point) => point.date === "2025-01-03",
    );
    expect(
      beforeCreation?.conversion?.accounts.some(
        (account) => account.accountId === "usd-cash",
      ),
    ).toBe(false);
    const afterClosure = getNetWorthTimeSeries(buildRepository(data)).find(
      (point) => point.date === "2025-01-12",
    );
    expect(
      afterClosure?.conversion?.accounts.some(
        (account) => account.accountId === "usd-cash",
      ),
    ).toBe(false);

    data.settings.baseCurrency = "USD";
    const inUsd = getNetWorthTimeSeries(buildRepository(data)).find(
      (point) => point.date === "2025-01-05",
    );
    expect(inUsd?.["GBP cash"]).toBeCloseTo(200 / 0.75);
    expect(
      inUsd?.conversion?.accounts
        .find((account) => account.accountId === "gbp-cash")
        ?.rates.at(0),
    ).toMatchObject({ method: "inverse", effectiveDate: "2025-01-03" });
  });

  it("marks a historical point incomplete without discarding native values", () => {
    const data = mixedCurrencyData();
    data.exchangeRateObservations = [];

    const point = getNetWorthTimeSeries(buildRepository(data)).at(-1);
    const usdAccount = point?.conversion?.accounts.find(
      (account) => account.accountId === "broker-usd",
    );

    expect(point?.total).toBeNull();
    expect(point?.conversion?.status).toBe("incomplete");
    expect(usdAccount).toMatchObject({
      nativeValue: 1_000,
      nativeCurrency: "USD",
      convertedValue: null,
      issues: [expect.objectContaining({ kind: "missing_exchange_rate" })],
    });
  });

  it("folds the mortgage into the property series and totals net worth", () => {
    const series = getNetWorthTimeSeries(buildRepository(homeData()));
    const point = series.at(-1);

    expect(point?.Home).toBe(90000);
    expect(point?.Mortgage).toBeUndefined();
    expect(point?.total).toBe(88000); // 90,000 equity − 2,000 card
  });

  it("omits contribution-only accounts instead of inventing zero valuations", () => {
    const data = homeData();
    data.accounts.push({
      id: "unvalued-isa",
      name: "Unvalued ISA",
      provider: "Broker",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0.07,
      createdAt: "2024-01-01",
    });
    data.capitalFlows = [
      {
        accountId: "unvalued-isa",
        date: "2024-01-01",
        amount: 4_000,
      },
    ];

    const point = getNetWorthTimeSeries(buildRepository(data)).at(-1);

    expect(point?.["Unvalued ISA"]).toBeUndefined();
    expect(point?.total).toBe(88_000);
  });

  it("adds a separate estimate for investments awaiting a market valuation", () => {
    const data = homeData();
    data.accounts.push({
      id: "growth-fund",
      name: "Growth fund",
      provider: "Broker",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });
    data.snapshots.push(
      { accountId: "growth-fund", date: "2024-01-01", balance: 0 },
      { accountId: "home", date: "2025-01-01", balance: 300_000 },
    );
    data.capitalFlows = [
      { accountId: "growth-fund", date: "2025-01-01", amount: 5_000 },
    ];

    const point = getNetWorthTimeSeries(buildRepository(data)).at(-1);

    expect(point?.["Growth fund"]).toBeUndefined();
    expect(point?.total).toBe(88_000);
    expect(point?.estimatedTotal).toBe(93_000);
  });

  it("adds a capital-flow point without leaking a later valuation", () => {
    const data = homeData();
    data.accounts.push({
      id: "growth-fund",
      name: "Growth fund",
      provider: "Broker",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });
    data.snapshots.push(
      {
        accountId: "growth-fund",
        date: "2024-01-01",
        balance: 1_000,
      },
      {
        accountId: "growth-fund",
        date: "2026-01-01",
        balance: 3_000,
      },
    );
    data.capitalFlows = [
      { accountId: "growth-fund", date: "2025-01-01", amount: 500 },
    ];

    const point = getNetWorthTimeSeries(buildRepository(data)).find(
      ({ date }) => date === "2025-01-01",
    );

    expect(point).toMatchObject({
      date: "2025-01-01",
      "Growth fund": 1_000,
      total: 89_000,
      estimatedTotal: 89_500,
    });
  });

  it("omits accounts whose only recorded balance is a closing zero", () => {
    const data = homeData();
    data.accounts.push({
      id: "repaid-loan",
      name: "Repaid loan",
      provider: "Private",
      currency: "GBP",
      assetType: "bonds",
      expectedAnnualReturn: 0,
      createdAt: "2023-01-01",
      closedAt: "2024-01-01",
    });
    data.snapshots.push({
      accountId: "repaid-loan",
      date: "2024-01-01",
      balance: 0,
    });

    const point = getNetWorthTimeSeries(buildRepository(data)).at(-1);

    expect(point?.["Repaid loan"]).toBeUndefined();
    expect(point?.total).toBe(88_000);
  });

  it("removes a closed investment from recorded and estimated net worth", () => {
    const data = homeData();
    data.accounts.push({
      id: "old-isa",
      name: "Old ISA",
      provider: "Broker",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0.05,
      createdAt: "2023-01-01",
      closedAt: "2025-01-01",
    });
    data.snapshots.push(
      { accountId: "old-isa", date: "2024-01-01", balance: 10_000 },
      { accountId: "home", date: "2025-01-01", balance: 300_000 },
    );

    const series = getNetWorthTimeSeries(buildRepository(data));

    expect(series[0]?.["Old ISA"]).toBe(10_000);
    expect(series.at(-1)?.["Old ISA"]).toBeUndefined();
    expect(series.at(-1)?.total).toBe(88_000);
    expect(series.at(-1)?.estimatedTotal).toBeUndefined();
  });

  it("stops netting a closed mortgage into its linked property", () => {
    const data = homeData();
    const mortgage = data.accounts.find((account) => account.id === "mortgage");
    if (mortgage == null) throw new Error("Expected mortgage fixture");
    mortgage.closedAt = "2025-01-01";
    data.snapshots.push(
      { accountId: "home", date: "2025-01-01", balance: 310_000 },
      { accountId: "mortgage", date: "2025-01-01", balance: -190_000 },
    );

    const point = getNetWorthTimeSeries(buildRepository(data)).at(-1);

    expect(point?.Home).toBe(310_000);
    expect(point?.Mortgage).toBeUndefined();
    expect(point?.total).toBe(308_000);
  });
});

describe("getPortfolioContributionTimeSeries", () => {
  it("accumulates imported and recorded external capital while internal transfers cancel", () => {
    const data = homeData();
    data.capitalFlows = [
      { accountId: "home", date: "2023-01-01", amount: 10_000 },
      { accountId: "home", date: "2023-02-01", amount: 500 },
      { accountId: "mortgage", date: "2023-02-01", amount: -500 },
    ];
    data.transfers = [
      {
        id: "deposit",
        date: "2023-03-01",
        toAccountId: "home",
        amount: 1_000,
      },
      {
        id: "withdrawal",
        date: "2023-04-01",
        fromAccountId: "home",
        amount: 200,
      },
      {
        id: "internal",
        date: "2023-05-01",
        fromAccountId: "home",
        toAccountId: "mortgage",
        amount: 300,
      },
    ];

    expect(getPortfolioContributionTimeSeries(buildRepository(data))).toEqual([
      { date: "2023-01-01", contributedCapital: 10_000 },
      { date: "2023-02-01", contributedCapital: 10_000 },
      { date: "2023-03-01", contributedCapital: 11_000 },
      { date: "2023-04-01", contributedCapital: 10_800 },
    ]);
  });
});

describe("getAccountDetail", () => {
  it("derives net contributed capital and current gain or loss", () => {
    const data = homeData();
    data.capitalFlows = [
      { accountId: "home", date: "2023-01-01", amount: 80000 },
      { accountId: "home", date: "2024-01-01", amount: 10000 },
    ];

    const account = getAccountDetail(buildRepository(data), "home");

    expect(account?.netContributed).toBe(90000);
    expect(account?.gainLoss).toBe(210000);
    expect(account?.capitalFlows).toEqual([
      { date: "2023-01-01", amount: 80000 },
      { date: "2024-01-01", amount: 10000 },
    ]);
  });

  it("rejects duplicate dated capital records before rendering date keys", () => {
    const data = homeData();
    data.capitalFlows = [
      { accountId: "home", date: "2024-01-01", amount: 1000 },
      { accountId: "home", date: "2024-01-01", amount: 2000 },
    ];

    expect(() => buildRepository(data)).toThrow(
      'Duplicate capital flow for account "home" on 2024-01-01',
    );
  });
});

describe("planned expenditure reference validation", () => {
  function dataWithSource(
    overrides: Partial<AssetTrackerData["accounts"][number]>,
  ): AssetTrackerData {
    const data = homeData();
    const source = data.accounts[0];
    if (source == null) throw new Error("Expected source account fixture");
    data.accounts[0] = {
      ...source,
      assetType: "cash",
      ...overrides,
    };
    data.plannedExpenditures = [
      {
        id: "new-car",
        name: "New car",
        amount: 20_000,
        date: "2099-06-01",
        fromAccountId: "home",
      },
    ];
    return data;
  }

  it.each([
    ["closed", { closedAt: "2025-01-01" }],
    ["a liability", { assetType: "debt" as const }],
    ["illiquid", { liquidity: "illiquid" as const }],
  ])(
    "rejects a persisted plan sourced from an account that is %s",
    (_label, overrides) => {
      expect(() => buildRepository(dataWithSource(overrides))).toThrow(
        'Planned expenditure "New car" references ineligible account "home"',
      );
    },
  );
});
