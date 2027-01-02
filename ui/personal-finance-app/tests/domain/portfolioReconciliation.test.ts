import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetTrackerData } from "@/personal-finance-app/domain";
import {
  buildRepository,
  defaultHouseholdFields,
  getCurrentRecurringPayBasis,
  getHousingPlanningPosition,
  getNetWorthTimeSeries,
  getPortfolioFinancialIndependence,
  reconcilePortfolio,
  representativeAnnualCurrentExpenditure,
  representativeAnnualExpenditure,
  representativeAnnualSavings,
} from "@/personal-finance-app/domain";
import { getLatestPortfolioValuation } from "../../domain/assetTrackerQueries";
import { calculateCoastFi } from "../../domain/coastFi";
import { forecastReview, rankCorrections } from "../../domain/dataQuality";
import {
  buildFiProjection,
  financialIndependenceAccountIds,
} from "../../domain/portfolioReconciliation";

import { retirementSpending } from "../../domain/retirementDefaults";

afterEach(() => {
  vi.useRealTimers();
});

function portfolioData(): AssetTrackerData {
  return {
    ...defaultHouseholdFields(),
    accounts: [
      {
        id: "portfolio",
        name: "Portfolio",
        provider: "Broker",
        currency: "GBP",
        assetType: "stocks",
        expectedAnnualReturn: 0.05,
        createdAt: "2024-01-01",
      },
    ],
    snapshots: [
      { accountId: "portfolio", date: "2024-01-31", balance: 100_000 },
      { accountId: "portfolio", date: "2024-02-29", balance: 108_000 },
      { accountId: "portfolio", date: "2024-03-31", balance: 113_000 },
    ],
    capitalFlows: [
      { accountId: "portfolio", date: "2024-02-15", amount: 5_000 },
      { accountId: "portfolio", date: "2024-03-15", amount: 2_000 },
    ],
    incomeHistory: [
      { date: "2024-02-29", amount: 10_000, currency: "GBP" },
      { date: "2024-03-31", amount: 8_000, currency: "GBP" },
    ],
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

describe("getCurrentRecurringPayBasis", () => {
  it("selects the latest active pay start regardless of flow order", () => {
    const data = portfolioData();
    data.recurringFlows = [
      "2024-02-01",
      "2024-03-01",
      "2024-01-01",
      "2024-04-01",
    ].map((startDate) => ({
      id: startDate,
      name: "Pay",
      toAccountId: "portfolio",
      currency: "GBP",
      amount: 4000,
      frequency: "monthly",
      startDate,
      compensationKind: "takeHomeIncome",
    }));
    const repository = buildRepository(data);
    const basis = getCurrentRecurringPayBasis(
      repository,
      "2024-03-31",
      () => 1,
    );
    expect(basis.latestRecordedPayStart).toBe("2024-03-01");
    expect(
      getCurrentRecurringPayBasis(repository, "2024-03-31", () => 0)
        .latestRecordedPayStart,
    ).toBeNull();
  });
});

describe("reconcilePortfolio", () => {
  it("requires spending evidence for savings even when employment pay is known", () => {
    const data = portfolioData();
    data.snapshots = [];
    data.recurringFlows = [
      {
        id: "salary",
        name: "Salary",
        toAccountId: "portfolio",
        currency: "GBP",
        amount: 4000,
        frequency: "monthly",
        startDate: "2024-01-01",
        compensationKind: "takeHomeIncome",
      },
    ];
    const result = getPortfolioFinancialIndependence(
      buildRepository(data),
      "2024-03-31",
    );
    expect(result.currentCompensation).toBeNull();
  });

  it("separates balance changes into retained income, expenditure, and valuation gains", () => {
    const periods = reconcilePortfolio(buildRepository(portfolioData()));

    expect(periods).toHaveLength(2);
    expect(periods[0]).toMatchObject({
      startDate: "2024-01-31",
      endDate: "2024-02-29",
      openingNetWorth: 100_000,
      closingNetWorth: 108_000,
      income: 10_000,
      netCapitalFlow: 5_000,
      retainedIncomeSource: "recorded-flows",
      valuationGain: 3_000,
      expenditure: 5_000,
    });
    expect(periods[1]).toMatchObject({
      startDate: "2024-02-29",
      endDate: "2024-03-31",
      openingNetWorth: 108_000,
      closingNetWorth: 113_000,
      income: 8_000,
      netCapitalFlow: 2_000,
      retainedIncomeSource: "recorded-flows",
      valuationGain: 3_000,
      expenditure: 6_000,
    });

    for (const period of periods) {
      expect(
        period.openingNetWorth +
          period.income -
          period.expenditure +
          period.valuationGain,
      ).toBe(period.closingNetWorth);
    }
  });

  it("converts historical income into the selected base currency", () => {
    const data = portfolioData();
    data.settings.baseCurrency = "USD";
    data.settings.valuationMaxAgeDays = 90;
    data.exchangeRateObservations = [
      {
        id: "gbp-usd",
        fromCurrency: "GBP",
        toCurrency: "USD",
        rate: 1.25,
        validAt: "2024-01-31",
        acceptedAt: "2024-01-31T12:00:00Z",
        source: { kind: "manual", id: "test" },
      },
    ];

    const periods = reconcilePortfolio(buildRepository(data));

    expect(periods.map((period) => period.income)).toEqual([12_500, 10_000]);
  });

  it("falls back to balance changes for balances-only spreadsheet data", () => {
    const data = portfolioData();
    data.snapshots = [
      { accountId: "portfolio", date: "2017-10-28", balance: 10_000 },
      { accountId: "portfolio", date: "2017-11-28", balance: 10_396 },
      { accountId: "portfolio", date: "2017-12-28", balance: 11_116.77 },
      { accountId: "portfolio", date: "2018-01-28", balance: 11_415.42 },
    ];
    data.capitalFlows = [];
    data.incomeHistory = [
      { date: "2017-11-28", amount: 1_574.36, currency: "GBP" },
      { date: "2017-12-28", amount: 1_574.36, currency: "GBP" },
      { date: "2018-01-28", amount: 1_574.36, currency: "GBP" },
    ];

    const periods = reconcilePortfolio(buildRepository(data));

    expect(periods).toHaveLength(3);
    for (const [index, expected] of [1_178.36, 853.59, 1_275.71].entries()) {
      expect(periods[index]?.expenditure).toBeCloseTo(expected);
    }
    expect(
      periods.every(
        (period) =>
          period.retainedIncomeSource === "balance-change" &&
          period.valuationGain === 0,
      ),
    ).toBe(true);
  });

  it("cancels signed internal transfers across accounts", () => {
    const data = portfolioData();
    data.accounts.push({
      id: "cash",
      name: "Cash",
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });
    data.snapshots.push(
      { accountId: "cash", date: "2024-01-31", balance: 10_000 },
      { accountId: "cash", date: "2024-02-29", balance: 5_000 },
    );
    data.capitalFlows.push(
      { accountId: "cash", date: "2024-02-10", amount: -1_000 },
      { accountId: "portfolio", date: "2024-02-10", amount: 1_000 },
    );

    expect(reconcilePortfolio(buildRepository(data))[0]?.netCapitalFlow).toBe(
      5_000,
    );
  });

  it.each([
    { ledger: true, transferred: 5000, unmatched: 0 },
    { ledger: false, transferred: 5000, unmatched: 0 },
    { ledger: undefined, transferred: 5000, unmatched: 0 },
    { ledger: true, transferred: 4000, unmatched: 5000 },
  ])(
    "reconciles a home deposit once with ledger=$ledger and transfer=$transferred",
    ({ ledger, transferred, unmatched }) => {
      const data = portfolioData();
      const date = "2024-02-29";
      data.accounts.push(
        {
          id: "bank",
          name: "Bank",
          provider: "Bank",
          assetType: "cash",
          currency: "GBP",
          createdAt: "2024-01-01",
          expectedAnnualReturn: 0,
        },
        {
          id: "home",
          name: "Home",
          provider: "Home",
          assetType: "property",
          currency: "GBP",
          createdAt: date,
          expectedAnnualReturn: 0,
        },
      );
      data.snapshots.push(
        { accountId: "bank", date: "2024-01-31", balance: 10000 },
        { accountId: "bank", date, balance: 5500 },
        { accountId: "home", date, balance: 5000 },
      );
      data.transfers = [
        {
          id: "deposit",
          date,
          amount: transferred,
          fromAccountId: "bank",
          toAccountId: "home",
        },
      ];
      data.capitalFlows =
        ledger === undefined ? [] : [{ accountId: "home", date, amount: 5000 }];
      if (ledger)
        data.capitalFlows.push({ accountId: "bank", date, amount: -4500 });
      const row = reconcilePortfolio(buildRepository(data))[0];
      expect(row).toMatchObject({
        personalCapitalFlow: 500,
        currentExpenditure: 9500,
        propertyFunding: unmatched,
      });
      expect(row?.propertyTransfers?.map((t) => t.amount)).toEqual(
        unmatched ? [] : [5000],
      );
    },
  );

  it("separates debt principal and external capital from personal saving", () => {
    const data = portfolioData();
    data.capitalFlows.push(
      {
        accountId: "portfolio",
        date: "2024-02-15",
        amount: 1_000,
        kind: "debtPrincipal",
      },
      {
        accountId: "portfolio",
        date: "2024-02-15",
        amount: 750,
        kind: "external",
      },
    );

    const summary = getPortfolioFinancialIndependence(
      buildRepository(data),
      "2024-03-31",
    );
    const period = summary.periods[0];
    expect(retirementSpending(summary)).toBe(
      summary.representativeAnnualCurrentExpenditure,
    );
    expect(retirementSpending(summary)).toBeGreaterThan(
      summary.annualCashFlowWhileMortgage ?? 0,
    );

    expect(period).toMatchObject({
      netCapitalFlow: 6_750,
      personalCapitalFlow: 6_000,
      debtPrincipalFlow: 1_000,
      externalCapitalFlow: 750,
      expenditure: 4_000,
      currentExpenditure: 5_000,
      valuationGain: 1_250,
    });
    expect(
      (period?.openingNetWorth ?? 0) +
        (period?.income ?? 0) -
        (period?.expenditure ?? 0) +
        (period?.externalCapitalFlow ?? 0) +
        (period?.valuationGain ?? 0),
    ).toBe(period?.closingNetWorth);
  });

  it("skips periods whose income boundaries do not match balance observations", () => {
    const data = portfolioData();
    data.snapshots = [
      { accountId: "portfolio", date: "2024-01-31", balance: 100_000 },
      { accountId: "portfolio", date: "2024-03-31", balance: 113_000 },
    ];

    expect(reconcilePortfolio(buildRepository(data))).toEqual([]);
  });

  it("uses median annualised expenditure from the latest periods", () => {
    const periods = reconcilePortfolio(buildRepository(portfolioData()));
    const expected = (5_000 * (365.2425 / 29) + 6_000 * (365.2425 / 31)) / 2;

    expect(representativeAnnualExpenditure(periods)).toBeCloseTo(expected);
    expect(representativeAnnualCurrentExpenditure(periods)).toBeCloseTo(
      expected,
    );
  });

  it("uses only the latest 12 periods and smooths a recent outlier", () => {
    const periods = Array.from({ length: 13 }, (_, index) => {
      const year = 2024 + Math.floor(index / 12);
      const month = String((index % 12) + 1).padStart(2, "0");
      return {
        startDate: `${year}-${month}-01`,
        endDate: `${year}-${month}-28`,
        openingNetWorth: 0,
        closingNetWorth: 0,
        income: 0,
        netCapitalFlow: 0,
        personalCapitalFlow: 0,
        debtPrincipalFlow: 0,
        externalCapitalFlow: 0,
        retainedIncomeSource: "recorded-flows" as const,
        valuationGain: 0,
        expenditure: index === 0 || index === 12 ? 100_000 : 1_000,
        currentExpenditure: index === 0 || index === 12 ? 100_000 : 1_000,
        days: 30,
        annualizedExpenditure: 0,
        annualizedCurrentExpenditure: 0,
      };
    });

    expect(representativeAnnualExpenditure(periods)).toBeCloseTo(
      (12_000 * 365.2425) / 360,
    );
  });

  it("derives savings rate, cash runway, and a portfolio FI date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    const data = portfolioData();
    data.accounts.push({
      id: "cash",
      name: "Emergency fund",
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.01,
      createdAt: "2024-01-01",
    });
    data.accounts.push({
      id: "pension",
      name: "Workplace pension",
      provider: "Pension provider",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0.05,
      createdAt: "2024-01-01",
    });
    data.snapshots.push(
      { accountId: "cash", date: "2024-01-31", balance: 12_000 },
      { accountId: "cash", date: "2024-02-29", balance: 12_000 },
      { accountId: "cash", date: "2024-03-31", balance: 12_000 },
      { accountId: "pension", date: "2024-01-31", balance: 20_000 },
      { accountId: "pension", date: "2024-02-29", balance: 20_000 },
      { accountId: "pension", date: "2024-03-31", balance: 20_000 },
    );

    const result = getPortfolioFinancialIndependence(
      buildRepository(data),
      "2026-01-01",
    );
    const expectedAnnualSavings = representativeAnnualSavings(result.periods);

    expect(result.savingsRate).toBeCloseTo(7_000 / 18_000);
    expect(result.representativeAnnualSavings).toBe(expectedAnnualSavings);
    expect(result.emergencyFund).toBe(12_000);
    expect(result.emergencyFundMonths).toBeCloseTo(
      (12_000 * 12) / (result.representativeAnnualExpenditure ?? 1),
    );
    expect(result.runway.cash.balance).toBe(12_000);
    expect(result.runway.liquid.balance).toBe(125_000);
    expect(result.runway.total.balance).toBe(145_000);
    expect(result.fiCapital).toBe(145_000);
    expect(
      financialIndependenceAccountIds(buildRepository(data), "2026-01-01"),
    ).toContain("pension");
    expect(result.runway.liquid.months).toBeLessThan(
      result.runway.total.months ?? 0,
    );
    expect(result.expectedRealReturn).toBeGreaterThan(0);
    expect(result.yearsToFi).toBeGreaterThan(0);
    expect(result.projectedFiDate).not.toBeNull();
    expect(result.projection.at(-1)?.projected).toBeGreaterThanOrEqual(
      result.target ?? Number.POSITIVE_INFINITY,
    );
  });

  it("uses active take-home and pension compensation for current savings", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    const data = portfolioData();
    data.accounts.push({
      id: "closed-pension",
      name: "Closed pension",
      provider: "Old provider",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0.05,
      createdAt: "2024-01-01",
      closedAt: "2025-12-31",
    });
    data.recurringFlows = [
      {
        id: "salary",
        name: "Salary",
        toAccountId: "portfolio",
        amount: 3_500,
        currency: "USD",
        conversion: {
          received: { amount: 2_800, currency: "GBP" },
          fee: { amount: 5, currency: "USD" },
          provider: "Current account",
        },
        compensationKind: "takeHomeIncome",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
      {
        id: "employee-pension",
        name: "Employee pension",
        toAccountId: "portfolio",
        amount: 700,
        currency: "GBP",
        compensationKind: "employeePension",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
      {
        id: "employer-pension",
        name: "Employer pension",
        toAccountId: "portfolio",
        amount: 350,
        currency: "GBP",
        compensationKind: "employerPension",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
      {
        id: "closed-pension-contribution",
        name: "Closed pension contribution",
        toAccountId: "closed-pension",
        amount: 1_000,
        currency: "GBP",
        compensationKind: "employerPension",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
    ];

    const result = getPortfolioFinancialIndependence(
      buildRepository(data),
      "2026-01-01",
    );
    const annualExpenditure = result.representativeAnnualExpenditure ?? 0;
    const expectedTakeHomeSavings = 33_600 - annualExpenditure;
    const expectedAnnualSavings = expectedTakeHomeSavings + 12_600;

    expect(result.currentCompensation).toEqual({
      annualTakeHomeIncome: 33_600,
      annualTakeHomeSavings: expectedTakeHomeSavings,
      annualEmployeePensionContribution: 8_400,
      annualEmployerPensionContribution: 4_200,
    });
    expect(result.representativeAnnualSavings).toBeCloseTo(
      expectedAnnualSavings,
    );
    expect(result.takeHomeSavingsRate).toBeCloseTo(
      expectedTakeHomeSavings / 33_600,
    );
    expect(result.savingsRate).toBeCloseTo(expectedAnnualSavings / 46_200);
  });

  it("includes home equity in net worth but excludes it from financial assets", () => {
    const data = portfolioData();
    data.accounts = [
      {
        id: "home",
        name: "Home",
        provider: "Owned",
        currency: "GBP",
        assetType: "property",
        expectedAnnualReturn: 0.03,
        createdAt: "2024-01-01",
      },
      {
        id: "mortgage",
        name: "Mortgage",
        provider: "Lender",
        currency: "GBP",
        assetType: "mortgage",
        expectedAnnualReturn: 0.04,
        linkedAccountId: "home",
        mortgageTerms: {
          firstPaymentDate: "2024-03-31",
          remainingTermMonths: 240,
          fees: [],
          overpayments: [],
          termChanges: [],
        },
        createdAt: "2024-01-01",
      },
    ];
    data.snapshots = [
      { accountId: "home", date: "2024-01-31", balance: 300_000 },
      { accountId: "mortgage", date: "2024-01-31", balance: -200_000 },
      { accountId: "home", date: "2024-02-29", balance: 300_000 },
      { accountId: "mortgage", date: "2024-02-29", balance: -200_000 },
    ];
    data.capitalFlows = [];
    data.incomeHistory = [
      { date: "2024-02-29", amount: 3_200, currency: "GBP" },
    ];
    const repository = buildRepository(data);
    const currentNetWorth =
      getNetWorthTimeSeries(repository).at(-1)?.total ?? 0;
    const result = getPortfolioFinancialIndependence(repository, "2026-01-01");

    expect(currentNetWorth).toBe(100_000);
    expect(result.fiCapital).toBe(0);
    expect(result.progress).toBe(0);
    expect(result.mortgageCashFlow).toMatchObject({
      annualRequiredCashFlow: expect.any(Number),
      annualEconomicCost: expect.any(Number),
      annualPrincipal: expect.any(Number),
    });
    expect(result.annualCashFlowWhileMortgage).toBeGreaterThan(
      result.annualExpenditureAfterMortgage ?? 0,
    );
    expect(result.target).toBeCloseTo(
      (result.annualExpenditureAfterMortgage ?? 0) / 0.04 +
        (result.mortgageReserve ?? 0),
    );
    const housingPosition = getHousingPlanningPosition(
      repository,
      result,
      "2026-01-01",
    );
    const removedMortgageCost =
      (result.representativeAnnualExpenditure ?? 0) -
      (result.annualExpenditureAfterMortgage ?? 0);
    expect(housingPosition?.annualMortgageExpenditureRemoved).toBeCloseTo(
      removedMortgageCost,
    );
    expect(housingPosition?.annualMortgageCashRequired).toBeCloseTo(
      result.mortgageCashFlow?.annualRequiredCashFlow ?? 0,
    );
    expect(housingPosition?.mortgagePayments?.length).toBeGreaterThan(0);
    expect(housingPosition?.mortgagePayments?.[0]).toMatchObject({
      accountId: "mortgage",
      openingBalance: expect.any(Number),
      principal: expect.any(Number),
      interest: expect.any(Number),
      fees: expect.any(Number),
    });
    expect(housingPosition?.liquidCapital).toBe(result.runway.liquid.balance);
    expect(housingPosition?.annualInvestableIncome).toBeCloseTo(
      (result.annualExpenditureAfterMortgage ?? 0) +
        (result.representativeAnnualSavings ?? 0) +
        removedMortgageCost,
    );
  });
});

it.each(["2024-02-20", "2024-03-03", null])(
  "keeps a cumulative mortgage reduction out of pay periods when posted on %s",
  (date) => {
    const data = mortgageHistory();
    data.capitalFlows = date
      ? [{ accountId: "home", date, amount: 4000, kind: "debtPrincipal" }]
      : [];
    const periods = reconcilePortfolio(buildRepository(data));
    expect(periods.map((p) => p.personalCapitalFlow)).toEqual([8000, 5000]);
    expect(periods[0]).toMatchObject({
      cumulativePrincipal: 4000,
      valuationGain: 0,
      netCapitalFlow: 12000,
    });
    expect(periods[1]?.debtPrincipalFlow).toBe(0);
    expect(representativeAnnualSavings(periods)).toBeCloseTo(
      ((8000 / 29 + 5000 / 31) * 365.2425) / 2,
    );
  },
);

function mortgageHistory() {
  const data = portfolioData();
  const base = data.accounts[0];
  if (!base) throw new Error("Missing portfolio");
  const property = { ...base, createdAt: "2023-01-01" };
  data.accounts.push(
    { ...property, id: "home", assetType: "property" },
    { ...property, id: "loan", assetType: "mortgage", linkedAccountId: "home" },
  );
  data.snapshots.push(
    { accountId: "home", date: "2023-01-01", balance: 150000 },
    { accountId: "loan", date: "2023-01-01", balance: -90000 },
    { accountId: "loan", date: "2024-02-29", balance: -86000 },
  );
  return data;
}

it.each([
  { ledger: "loan", scheduled: 7200 },
  { ledger: "home", scheduled: 4800 },
])(
  "replaces principal recorded on $ledger with £$scheduled of scheduled mortgage payments and keeps the car loan",
  ({ ledger, scheduled }) => {
    const data = mortgageHistory();
    const loan = data.accounts.find((account) => account.id === "loan");
    if (!loan) throw new Error("Missing mortgage");
    loan.expectedAnnualReturn = 0;
    loan.mortgageTerms = {
      firstPaymentDate: "2024-03-31",
      remainingTermMonths: 12,
      fees: [],
      overpayments: [],
      termChanges: [],
    };
    data.accounts.push({
      ...loan,
      id: "car",
      assetType: "debt",
      linkedAccountId: undefined,
      mortgageTerms: undefined,
    });
    const date = "2024-02-29";
    data.snapshots = [
      { accountId: "loan", date: "2024-01-31", balance: -scheduled - 500 },
      { accountId: "loan", date, balance: -scheduled },
      { accountId: "car", date: "2024-01-31", balance: -5000 },
      { accountId: "car", date, balance: -4727 },
    ];
    data.capitalFlows = [
      { accountId: ledger, date, amount: 500, kind: "debtPrincipal" },
      { accountId: "car", date, amount: 273, kind: "debtPrincipal" },
    ];
    data.incomeHistory = [{ date, amount: 2773, currency: "GBP" }];
    const summary = getPortfolioFinancialIndependence(
      buildRepository(data),
      date,
    );
    const annualize = 365.2425 / 29;
    expect(summary.representativeAnnualCurrentExpenditure).toBeCloseTo(
      2773 * annualize,
    );
    expect(summary.annualExpenditureAfterMortgage).toBeCloseTo(
      2000 * annualize,
    );
    const required = 2273 * annualize + scheduled;
    expect(summary.annualCashFlowWhileMortgage).toBeCloseTo(required);
    expect(retirementSpending(summary)).toBeCloseTo(required);
  },
);

it("keeps individual repayments when a statement spans multiple dated entries", () => {
  const data = mortgageHistory();
  data.capitalFlows = [
    {
      accountId: "loan",
      date: "2024-01-20",
      amount: 2000,
      kind: "debtPrincipal",
    },
    {
      accountId: "loan",
      date: "2024-02-20",
      amount: 2000,
      kind: "debtPrincipal",
    },
  ];
  const [period] = reconcilePortfolio(buildRepository(data));
  expect(period?.debtPrincipalFlow).toBe(2000);
  expect(period?.cumulativePrincipal).toBeUndefined();
});

it("does not use a mismatched entry or increasing loan balance as cumulative principal", () => {
  const data = mortgageHistory();
  data.capitalFlows = [
    {
      accountId: "loan",
      date: "2024-02-20",
      amount: 250,
      kind: "debtPrincipal",
    },
  ];
  data.snapshots.push({
    accountId: "loan",
    date: "2024-06-30",
    balance: -88000,
  });
  data.incomeHistory.push({
    date: "2024-06-30",
    amount: 5000,
    currency: "GBP",
  });
  const periods = reconcilePortfolio(buildRepository(data));
  expect(periods.map((p) => p.debtPrincipalFlow)).toEqual([250, 0, 0]);
  expect(periods.every((p) => p.cumulativePrincipal == null)).toBe(true);
});

it("waits for a statement-date conversion even when both period ends have rates", () => {
  const data = mortgageHistory();
  for (const account of data.accounts)
    if (account.id !== "portfolio") account.currency = "USD";
  data.incomeHistory = [
    { date: "2024-01-31", amount: 9000, currency: "GBP" },
    { date: "2024-03-31", amount: 8000, currency: "GBP" },
  ];
  const rate = (validAt: string) => ({
    id: validAt,
    validAt,
    acceptedAt: `${validAt}T00:00:00Z`,
    fromCurrency: "USD" as const,
    toCurrency: "GBP" as const,
    rate: 0.8,
    source: { kind: "manual" as const, id: "test" },
  });
  data.exchangeRateObservations = [rate("2024-01-31"), rate("2024-03-31")];
  const periods = () => reconcilePortfolio(buildRepository(data));
  expect(periods()).toEqual([]);
  data.exchangeRateObservations.push(rate("2024-02-29"));
  expect(periods()[0]?.cumulativePrincipal).toBe(3200);
});

it("keeps an exact investment balance period when a later payday has no balance", () => {
  const data = portfolioData();
  data.capitalFlows = [];
  data.incomeHistory = [
    { date: "2024-02-29", amount: 10000, currency: "GBP" },
    { date: "2024-03-30", amount: 8000, currency: "GBP" },
  ];
  expect(reconcilePortfolio(buildRepository(data))).toMatchObject([
    { endDate: "2024-02-29", expenditure: 2000, personalCapitalFlow: 8000 },
  ]);
});

it("mixes exact and monthly periods without counting any pay or balance change twice", () => {
  const data = portfolioData();
  data.capitalFlows = [];
  const account = data.accounts[0];
  if (!account) throw new Error("Missing portfolio");
  account.assetType = "cash";
  data.snapshots.push(
    { accountId: "portfolio", date: "2024-02-20", balance: 105000 },
    { accountId: "portfolio", date: "2024-04-30", balance: 114000 },
  );
  data.incomeHistory = [
    { date: "2024-02-20", amount: 7000, currency: "GBP" },
    { date: "2024-02-27", amount: 4000, currency: "GBP" },
    { date: "2024-03-31", amount: 8000, currency: "GBP" },
    { date: "2024-04-30", amount: 6000, currency: "GBP" },
  ];
  expect(
    reconcilePortfolio(buildRepository(data)).map((p) => [
      p.startDate,
      p.endDate,
      p.income,
      p.personalCapitalFlow,
    ]),
  ).toEqual([
    ["2024-01-31", "2024-02-20", 7000, 5000],
    ["2024-02-20", "2024-02-29", 4000, 3000],
    ["2024-02-29", "2024-03-31", 8000, 5000],
    ["2024-03-31", "2024-04-30", 6000, 1000],
  ]);
});

it("uses the latest mortgage payoff date even when the shorter loan comes last", () => {
  const data = portfolioData();
  for (const months of [13, 2]) {
    const id = `loan-${months}`;
    data.accounts.push({
      id,
      name: id,
      provider: "Bank",
      assetType: "mortgage",
      currency: "GBP",
      createdAt: "2024-01-01",
      expectedAnnualReturn: 0,
      mortgageTerms: {
        firstPaymentDate: "2024-02-01",
        remainingTermMonths: months,
        fees: [],
        overpayments: [],
        termChanges: [],
      },
    });
    data.snapshots.push({
      accountId: id,
      date: "2024-01-01",
      balance: -100 * months,
    });
  }
  const result = getPortfolioFinancialIndependence(
    buildRepository(data),
    "2024-01-01",
  );
  expect(result.mortgageCashFlow?.payoffDate).toBe("2025-02-01");
});

it("keeps only upcoming plan-currency instalments with their own balances and charges", () => {
  const data = portfolioData();
  data.settings.valuationMaxAgeDays = 365;
  const loan = {
    id: "loan",
    name: "Home loan",
    provider: "Bank",
    assetType: "mortgage" as const,
    currency: "GBP" as const,
    createdAt: "2024-01-01",
    expectedAnnualReturn: 0,
    mortgageTerms: {
      firstPaymentDate: "2024-01-01",
      remainingTermMonths: 4,
      termChanges: [],
      overpayments: [{ date: "2024-03-01", amount: 50 }],
      overpaymentAllowance: { amount: 10, chargeRate: 0.1 },
      fees: [{ date: "2024-03-01", amount: 5 }],
    },
  };
  data.accounts.push(
    loan,
    { ...loan, id: "usd", currency: "USD" },
    { ...loan, id: "repaid" },
    { ...loan, id: "old", closedAt: "2024-02-01" },
    {
      id: "home",
      name: "Home",
      provider: "Land Registry",
      assetType: "property",
      currency: "GBP",
      createdAt: "2024-01-01",
      expectedAnnualReturn: 0,
    },
  );
  for (const accountId of ["loan", "usd", "repaid", "old"]) {
    data.snapshots.push({
      accountId,
      date: "2024-01-01",
      balance: accountId === "repaid" ? 0 : -300,
    });
  }
  data.snapshots.push({
    accountId: "home",
    date: "2024-03-01",
    balance: 300_000,
  });
  const result = getPortfolioFinancialIndependence(
    buildRepository(data),
    "2024-03-01",
  );
  expect(result.mortgageCashFlow?.annualRequiredCashFlow).toBe(209);
  data.exchangeRateObservations = [
    {
      id: "usd-gbp",
      fromCurrency: "USD",
      toCurrency: "GBP",
      rate: 0.8043,
      validAt: "2024-03-01",
      acceptedAt: "2024-03-01T00:00:00Z",
      source: { kind: "manual", id: "test" },
    },
  ];
  const converted = getPortfolioFinancialIndependence(
    buildRepository(data),
    "2024-03-01",
  );
  expect(converted.mortgageCashFlow?.annualRequiredCashFlow).toBeCloseTo(
    377.1,
    2,
  );
  expect(converted.mortgages).toEqual(result.mortgages);
  expect(
    getHousingPlanningPosition(
      buildRepository(data),
      converted,
      "2024-03-01",
    )?.mortgagePayments?.find(({ accountId }) => accountId === "usd"),
  ).toMatchObject({
    openingBalance: 160.86,
    principal: 120.645,
    fees: 7.2387,
  });
  const afterPayoff = getPortfolioFinancialIndependence(
    buildRepository(data),
    "2024-05-01",
  );
  expect(afterPayoff.mortgageCashFlow).toBeNull();
  expect(afterPayoff.mortgages).toEqual([
    {
      accountId: "loan",
      annualRequiredCashFlow: 0,
      annualPrincipal: 0,
      payments: [],
    },
  ]);
  expect(result.mortgages).toEqual([
    {
      accountId: "loan",
      annualRequiredCashFlow: 209,
      annualPrincipal: 200,
      payments: [
        {
          date: "2024-03-01",
          openingBalance: 200,
          principal: 150,
          interest: 0,
          fees: 9,
        },
        {
          date: "2024-04-01",
          openingBalance: 50,
          principal: 50,
          interest: 0,
          fees: 0,
        },
      ],
    },
  ]);
});
function mortgageHousehold() {
  const data = portfolioData();
  const asOf = "2026-01-01";
  data.settings.expectedAnnualInflation = 0;
  data.accounts = [
    {
      id: "portfolio",
      name: "Portfolio",
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: asOf,
    },
    {
      id: "mortgage",
      name: "Mortgage",
      provider: "Lender",
      currency: "GBP",
      assetType: "mortgage",
      expectedAnnualReturn: 0,
      createdAt: asOf,
      mortgageTerms: {
        firstPaymentDate: "2026-02-01",
        remainingTermMonths: 12,
        fees: [],
        overpayments: [],
        termChanges: [],
      },
    },
  ];
  data.snapshots = [
    { accountId: "portfolio", date: asOf, balance: 300_600 },
    { accountId: "mortgage", date: asOf, balance: -1_200 },
  ];
  data.capitalFlows = [];
  data.incomeHistory = [];
  data.spendingBaselines = [
    {
      id: "forecast-budget",
      seriesId: "budget",
      version: 1,
      status: "active",
      effectiveDate: asOf,
      createdAt: `${asOf}T12:00:00Z`,
      currency: "GBP",
      annualEssentialSpending: 12_000,
      annualDiscretionarySpending: 0,
      annualDebtCashFlow: 1_200,
      ownership: { kind: "personal", memberId: "primary" },
      source: { kind: "manual" },
    },
  ];
  data.recurringFlows = [
    {
      id: "compensation",
      name: "Pay",
      toAccountId: "portfolio",
      amount: 1_100,
      currency: "GBP",
      frequency: "monthly",
      startDate: asOf,
      compensationKind: "takeHomeIncome",
    },
  ];

  return { data, asOf };
}

it("orders unusual periods by the largest discrepancy and ignores future income", () => {
  const data = portfolioData();
  data.incomeHistory.reverse();
  data.incomeHistory.push({ date: "2027-03-01", amount: 500, currency: "GBP" });
  const repository = buildRepository(data);
  const fi = getPortfolioFinancialIndependence(repository, "2024-03-31");
  const period = fi.periods[0];
  if (!period) throw new Error("Expected a reconciled pay period");
  fi.periods = [
    { ...period, currentExpenditure: -25, propertyFunding: 0 },
    {
      ...period,
      endDate: "2024-03-31",
      currentExpenditure: 500,
      propertyFunding: -800,
    },
  ];
  const review = forecastReview({
    repository,
    valuation: getLatestPortfolioValuation(repository),
    fi,
    household: data.household,
    ownership: data.ownership,
    today: "2024-04-01",
  });
  expect(review.people[0]?.last).toBe("2024-03-31");
  expect(review.periods.map((p) => [p.end, p.amount])).toEqual([
    ["2024-03-31", 800],
    ["2024-02-29", 25],
  ]);
});

it("separates unknown balances from older records and ignores closed accounts", () => {
  const data = portfolioData();
  const account = data.accounts[0];
  if (!account) throw new Error("missing portfolio fixture");
  data.accounts.push(
    { ...account, id: "unknown", name: "Unknown" },
    { ...account, id: "closed", name: "Closed", closedAt: "2025-01-01" },
  );
  const repository = buildRepository(data);
  const fi = getPortfolioFinancialIndependence(repository, "2026-01-01");
  const review = forecastReview({
    repository,
    valuation: getLatestPortfolioValuation(repository),
    fi,
    ownership: data.ownership,
    household: data.household,
    today: "2027-01-01",
  });
  expect(review.balances.map((b) => b.id)).toEqual(["portfolio", "unknown"]);
  expect(review.balances.find((b) => b.id === "unknown")?.value).toBeNull();
  expect(review.project({ kind: "spending", monthly: 100 })).toBeNull();
  expect(rankCorrections(review, -10, 100).map((r) => r.key)).not.toContain(
    "account-unknown",
  );
});

it("releases mortgage reserves as payments come due and keeps projecting through payoff", () => {
  const { data, asOf } = mortgageHousehold();
  const result = getPortfolioFinancialIndependence(buildRepository(data), asOf);

  expect(result.target).toBe(301_200);
  expect(result.mortgageReserve).toBe(1_200);
  expect(result.projection[1]).toEqual({
    date: "2026-02-01",
    projected: 300_600,
    target: 301_100,
  });
  expect(result.projectedFiDate).toBe("2026-07-01");
  expect(result.projection.at(-1)).toEqual({
    date: "2027-01-01",
    projected: 300_600,
    target: 300_000,
  });
});

it("replays a correction against the same history without editing snapshots", () => {
  const { data, asOf } = mortgageHousehold();
  const result = getPortfolioFinancialIndependence(buildRepository(data), asOf);
  // At zero growth a 10% correction removes £30,060. Saving £100/month
  // after payoff then takes 295 more months to cover £29,460.
  const repository = buildRepository(data);
  const review = forecastReview({
    repository,
    fi: result,
    valuation: getLatestPortfolioValuation(repository),
    ownership: data.ownership,
    household: data.household,
    today: "2026-04-02",
  });
  expect(review.balances.map((b) => b.id)).toEqual(["portfolio", "mortgage"]);
  expect(rankCorrections(review, -10, 100).map((r) => r.gap)).toEqual([
    30060, 30000,
  ]);
  expect(rankCorrections(review, 5, 100).map((r) => r.gap)).toEqual([
    30000, -15030,
  ]);
  expect(
    review.project({
      kind: "balance",
      accountId: "portfolio",
      amount: 270540,
    }),
  ).toEqual({ date: "2051-08-01" });
  expect(review.project({ kind: "spending", monthly: 100 })).toEqual({
    date: null,
  });
  expect(review.project({ kind: "spending", monthly: 0 })).toEqual({
    date: result.projectedFiDate,
  });
  expect(
    repository.snapshots.find((r) => r.accountId === "portfolio")?.balance,
  ).toBe(300600);
});
it("does not count a temporary FI crossing before a salary ends", () => {
  const { data, asOf } = mortgageHousehold();
  data.recurringFlows = data.recurringFlows.map((flow) => ({
    ...flow,
    endDate: "2027-01-01",
  }));
  const result = getPortfolioFinancialIndependence(buildRepository(data), asOf);
  expect(result.projection[12]?.projected).toBe(300_600);
  expect(result.projectedFiDate).toBeNull();
  expect(result.yearsToFi).toBeNull();
  expect(result.projection[13]?.projected).toBe(299_600);
});

it("keeps the later FI crossing after a break between salaries", () => {
  const { data, asOf } = mortgageHousehold();
  data.recurringFlows = data.recurringFlows.flatMap((flow) => [
    { ...flow, endDate: "2027-01-01" },
    { ...flow, id: "new-pay", startDate: "2027-03-01", amount: 1_200 },
  ]);
  const result = getPortfolioFinancialIndependence(buildRepository(data), asOf);
  expect(result.projection[13]?.projected).toBe(299_600);
  expect(result.projectedFiDate).toBe("2027-04-01");
  expect(result.yearsToFi).toBe(1.25);
  expect(result.projection.at(-1)).toEqual({
    date: "2027-04-01",
    projected: 300_000,
    target: 300_000,
  });
});

it("does not extend a fixed-term salary to reach Coast FI when real returns are negative", () => {
  const { data, asOf } = mortgageHousehold();
  data.settings.expectedAnnualInflation = 0.02;
  data.recurringFlows = data.recurringFlows.map((flow) => ({
    ...flow,
    amount: 5_000,
    endDate: "2026-03-01",
  }));
  const result = getPortfolioFinancialIndependence(buildRepository(data), asOf);
  expect(result.expectedRealReturn).toBeLessThan(0);
  expect(result.fiAnnualSavings).toBeGreaterThan(40_000);
  expect(calculateCoastFi(result, asOf, "2036-01-01")).toMatchObject({
    reached: false,
    projectedCoastDate: null,
  });
});

it("waits for savings to cover a scheduled cost even if the opening portfolio exceeds its target", () => {
  const result = buildFiProjection({
    startDate: "2026-01-01",
    target: 100,
    currentNetWorth: 110,
    annualSavings: 120,
    expectedRealReturn: 0,
    mortgageReserve: 0,
    payments: [],
    scheduled: [{ date: "2026-02-12", amount: -160 }],
  });
  expect(result.projection[2]?.projected).toBe(-30);
  expect(result.projectedFiDate).toBe("2027-04-01");
  expect(result.yearsToFi).toBe(1.25);
});

it("leaves FI undated if the last savings payment falls outside the forecast", () => {
  const result = buildFiProjection({
    startDate: "2026-01-01",
    throughDate: "2026-02-01",
    target: 100,
    currentNetWorth: 80,
    annualSavings: 120,
    expectedRealReturn: 0,
    mortgageReserve: 0,
    payments: [],
  });
  expect(result.projection.at(-1)).toEqual({
    date: "2026-02-01",
    projected: 90,
    target: 100,
  });
  expect(result.projectedFiDate).toBeNull();
  expect(result.yearsToFi).toBeNull();
});

it("reuses forecast rows within one valuation and isolates later valuations", () => {
  const repo = buildRepository(portfolioData());
  const current = getPortfolioFinancialIndependence(repo, "2026-01-01");
  const next = getPortfolioFinancialIndependence(repo, "2026-02-01");
  expect(current.projection).toBe(current.projection);
  expect(current.runwayForecast).toBe(current.runwayForecast);
  expect(next.runwayForecast).not.toBe(current.runwayForecast);
  expect(next.projection).not.toBe(current.projection);
});

it("infers financial saving from cash changes without counting house price gains", () => {
  const data = portfolioData();
  data.capitalFlows = [];
  data.accounts = data.accounts.map((a) => ({ ...a, assetType: "property" }));
  const result = () =>
    getPortfolioFinancialIndependence(buildRepository(data), "2024-03-31");
  expect(result().fiAnnualSavings).toBeNull();
  data.accounts.push({
    id: "cash",
    name: "Bank",
    provider: "Bank",
    assetType: "cash",
    currency: "GBP",
    createdAt: "2024-01-01",
    expectedAnnualReturn: 0.04,
  });
  data.snapshots.push(
    ...data.snapshots.map(({ date }, index) => ({
      date,
      accountId: "cash",
      balance: 1000 + index * 500,
    })),
  );
  const fi = result();
  expect(fi.fiAnnualSavings).toBeCloseTo(
    (500 * 365.2425 * (1 / 29 + 1 / 31)) / 2,
  );
  expect(fi.projectedFiDate).not.toBeNull();
  data.capitalFlows.push({
    accountId: "cash",
    date: "2024-02-15",
    amount: 250,
  });
  expect(result().fiAnnualSavings).toBeCloseTo((250 * 365.2425) / 29);
});
