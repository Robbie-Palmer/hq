import { describe, expect, it } from "vitest";
import {
  type AssetTrackerData,
  buildRepository,
  buildRunwayForecast,
  defaultHouseholdFields,
} from "@/personal-finance-app/domain";
import { projectBalances } from "../../domain/runwayForecast";

function forecastData(): AssetTrackerData {
  return {
    ...defaultHouseholdFields(),
    accounts: [
      {
        id: "current",
        name: "Current account",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        liquidity: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
      {
        id: "isa",
        name: "Stocks ISA",
        taxWrapper: "isa",
        provider: "Broker",
        currency: "GBP",
        assetType: "stocks",
        liquidity: "liquid",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
      {
        id: "pension",
        name: "Workplace pension",
        provider: "Provider",
        currency: "GBP",
        assetType: "stocks",
        liquidity: "illiquid",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
      {
        id: "debt",
        name: "Loan",
        provider: "Lender",
        currency: "GBP",
        assetType: "debt",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
    ],
    snapshots: [
      { accountId: "current", date: "2026-01-01", balance: 10_000 },
      { accountId: "isa", date: "2026-01-01", balance: 20_000 },
      { accountId: "pension", date: "2026-01-01", balance: 30_000 },
      { accountId: "debt", date: "2026-01-01", balance: -5_000 },
    ],
    capitalFlows: [],
    incomeHistory: [],
    salaryHistory: [],
    transfers: [],
    recurringFlows: [
      {
        id: "salary",
        name: "Salary",
        toAccountId: "current",
        amount: 3_000,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
      {
        id: "isa-saving",
        name: "ISA saving",
        fromAccountId: "current",
        toAccountId: "isa",
        amount: 500,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
      {
        id: "employer-pension",
        name: "Employer pension",
        toAccountId: "pension",
        amount: 300,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
    ],
    plannedExpenditures: [
      {
        id: "holiday",
        name: "Holiday",
        amount: 6_000,
        date: "2026-01-15",
        fromAccountId: "current",
      },
    ],
    planningCases: [],
    futureCashFlows: [
      {
        id: "holiday",
        name: "Holiday",
        kind: "commitment",
        status: "active",
        changeability: "variable",
        refundable: false,
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "payment-1",
            direction: "payment",
            fromAccountId: "current",
            amount: 6_000,
            dueDate: "2026-01-15",
            actuals: [],
          },
        ],
      },
    ],
    forecastAssumptionSets: [],
    settings: {
      expectedAnnualInflation: 0,
      withdrawalRate: 0.04,
      baseCurrency: "GBP",
      valuationMaxAgeDays: 7,
    },
  };
}

describe("buildRunwayForecast", () => {
  it("projects income, transfers, spending, and a dated purchase by access tier", () => {
    const projection = buildRunwayForecast({
      repository: buildRepository(forecastData()),
      annualExpenditure: 24_000,
      annualCurrentExpenditure: 24_000,
      startDate: "2026-01-01",
      months: 1,
    });

    expect(projection).toHaveLength(2);
    expect(projection[0]).toMatchObject({
      cashBalance: 10_000,
      liquidBalance: 30_000,
      totalBalance: 55_000,
    });
    expect(projection[1]).toMatchObject({
      cashBalance: 4_500,
      liquidBalance: 25_000,
      totalBalance: 50_300,
      baselineCashMonths: 5.25,
      baselineLiquidMonths: 15.5,
      baselineTotalMonths: 28.15,
    });
    expect(projection[1]?.cashMonths).toBe(2.25);
    expect(projection[1]?.liquidMonths).toBe(12.5);
    expect(projection[1]?.totalMonths).toBe(25.15);
  });

  it("combines incoming and outgoing events without changing the baseline path", () => {
    const data = forecastData();
    data.recurringFlows = [];
    data.plannedExpenditures = [];
    data.futureCashFlows = [
      {
        id: "payoff",
        name: "Employment settlement",
        kind: "commitment",
        status: "active",
        changeability: "fixed",
        refundable: false,
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "receipt-1",
            direction: "receipt",
            toAccountId: "current",
            amount: 2_000,
            dueDate: "2026-01-15",
            actuals: [],
          },
        ],
      },
      {
        id: "training",
        name: "Training course",
        kind: "decision",
        status: "selected",
        reversibility: "partly-reversible",
        dependencyIds: [],
        alternativeToIds: [],
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "payment-1",
            direction: "payment",
            fromAccountId: "current",
            expectedDate: "2026-01-20",
            minimumAmount: 500,
            expectedAmount: 500,
            maximumAmount: 500,
            actuals: [],
          },
        ],
      },
    ];

    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 1,
    });

    expect(projection[1]).toMatchObject({
      cashBalance: 10_500,
      totalBalance: 55_500,
      monthlyBreakdown: {
        committedReceipts: 2_000,
        selectedDecisionCashFlows: 500,
        committedCashFlows: 0,
        selectedDecisionReceipts: 0,
      },
    });
  });

  it("converts a receipt using its destination account currency", () => {
    const data = forecastData();
    data.recurringFlows = [];
    data.plannedExpenditures = [];
    data.accounts.push({
      id: "usd-cash",
      name: "US dollar cash",
      provider: "Bank",
      currency: "USD",
      assetType: "cash",
      liquidity: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2025-01-01",
    });
    data.snapshots.push({
      accountId: "usd-cash",
      date: "2026-01-01",
      balance: 1_000,
    });
    data.exchangeRateObservations = [
      {
        id: "usd-gbp",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.8,
        validAt: "2026-01-01",
        acceptedAt: "2026-01-01T12:00:00Z",
        source: { kind: "manual", id: "test" },
      },
    ];
    data.futureCashFlows = [
      {
        id: "refund",
        name: "US tax refund",
        kind: "commitment",
        status: "active",
        changeability: "fixed",
        refundable: false,
        labels: [],
        currency: "USD",
        stages: [
          {
            id: "receipt-1",
            direction: "receipt",
            toAccountId: "usd-cash",
            amount: 100,
            dueDate: "2026-01-15",
            actuals: [],
          },
        ],
      },
    ];

    const baselineData = structuredClone(data);
    baselineData.futureCashFlows = [];
    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 1,
    });
    const baseline = buildRunwayForecast({
      repository: buildRepository(baselineData),
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 1,
    });

    expect(
      (projection[1]?.totalBalance ?? 0) - (baseline[1]?.totalBalance ?? 0),
    ).toBeCloseTo(80, 2);
    expect(projection[1]?.monthlyBreakdown.committedReceipts).toBe(80);
  });

  it("returns no forecast until spending can be reconciled", () => {
    expect(
      buildRunwayForecast({
        repository: buildRepository(forecastData()),
        annualExpenditure: null,
        annualCurrentExpenditure: null,
        startDate: "2026-01-01",
      }),
    ).toEqual([]);
  });

  it("reports unfunded spending when only restricted assets remain", () => {
    const data = forecastData();
    data.recurringFlows = [];
    data.plannedExpenditures = [];
    data.futureCashFlows = [];
    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 32,
    });

    expect(projection[1]?.monthlyBreakdown.spendingDrawdown).toEqual({
      cash: 1_000,
      liquid: 0,
      illiquid: 0,
      unfunded: 0,
    });
    expect(projection[11]?.monthlyBreakdown.spendingDrawdown).toEqual({
      cash: 0,
      liquid: 1_000,
      illiquid: 0,
      unfunded: 0,
    });
    expect(projection[31]?.monthlyBreakdown.spendingDrawdown).toEqual({
      cash: 0,
      liquid: 0,
      illiquid: 0,
      unfunded: 1_000,
    });
    expect(projection[31]).toMatchObject({
      liquidBalance: 0,
      totalBalance: 24_000,
      shortfallDebt: 1_000,
    });
    expect(projection[32]).toMatchObject({
      liquidBalance: 0,
      totalBalance: 23_000,
      shortfallDebt: 2_000,
      totalMonths: 23,
      baselineTotalMonths: 23,
    });
  });

  it("deducts gaps from growing restricted assets on both forecast paths", () => {
    const data = forecastData();
    data.recurringFlows = [];
    data.snapshots = [
      { accountId: "pension", date: "2026-01-01", balance: 30_000 },
    ];
    data.settings.expectedAnnualInflation = 0.02;
    const pension = data.accounts.find((account) => account.id === "pension");
    if (!pension) throw new Error("Missing pension fixture");
    pension.expectedAnnualReturn = 0.06;
    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 12,
    });
    const end = projection.at(-1);
    const grownPension = (30_000 * 1.06) / 1.02;
    // Only the planned path includes the £6,000 holiday.
    expect(end?.shortfallDebt).toBeCloseTo(18_000);
    expect(end?.totalBalance).toBeCloseTo(grownPension - 18_000);
    expect(end?.baselineTotalMonths).toBeCloseTo(
      (grownPension - 12_000) / 1_000,
    );
  });

  it("can fund a purchase from an ISA without reducing the cash line", () => {
    const data = forecastData();
    const cashFlow = data.futureCashFlows[0];
    if (cashFlow?.kind !== "commitment") {
      throw new Error("fixture has no commitment");
    }
    data.futureCashFlows[0] = {
      ...cashFlow,
      stages: cashFlow.stages.map((stage) => ({
        ...stage,
        fromAccountId: "isa",
      })),
    };
    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 24_000,
      annualCurrentExpenditure: 24_000,
      startDate: "2026-01-01",
      months: 1,
    });

    expect(projection[1]).toMatchObject({
      cashBalance: 10_500,
      liquidBalance: 25_000,
      totalBalance: 50_300,
    });
  });

  it.each([0, 0.12])(
    "finances only the gap on a planned payment at rate %s",
    (rate) => {
      const data = forecastData();
      data.recurringFlows = [];
      data.snapshots = [
        { accountId: "current", date: "2026-01-01", balance: 5_000 },
      ];
      const rows = projectBalances({
        repository: buildRepository(data),
        annualExpenditure: 0,
        startDate: "2026-01-01",
        months: 13,
        includePlannedExpenditures: true,
        shortfallBorrowingRate: rate,
      });

      expect(rows[1]?.monthlyBreakdown.spendingDrawdown.unfunded).toBe(1_000);
      expect(rows[1]?.balances.totalBalance).toBe(-1_000);
      expect(rows[1]?.balances.shortfallDebt).toBe(1_000);
      expect(rows[1]?.accountBalances.current).toBe(0);
      expect(rows[1]?.monthlyBreakdown.cashMovement).toMatchObject({
        spending: 0,
        plannedCashFlows: -5_000,
      });
      expect(rows.at(-1)?.balances.shortfallDebt).toBeCloseTo(
        1_000 * (1 + rate),
        6,
      );
      expect(rows.at(-1)?.balances.totalBalance).toBeCloseTo(
        -1_000 * (1 + rate),
        6,
      );
    },
  );

  it("compounds balances at their expected return after inflation", () => {
    const data = forecastData();
    const cash = data.accounts[0];
    if (!cash) throw new Error("fixture has no cash account");
    cash.expectedAnnualReturn = 0.12;
    data.recurringFlows = [];
    data.plannedExpenditures = [];
    data.futureCashFlows = [];
    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 0,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 1,
    });

    expect(projection[1]?.cashBalance).toBeCloseTo(
      10_000 * 1.12 ** (1 / 12),
      2,
    );
  });

  it("scales a converted payment and fee when a liability is nearly repaid", () => {
    const data = forecastData();
    const debt = data.accounts.find((account) => account.id === "debt");
    const debtSnapshot = data.snapshots.find(
      (snapshot) => snapshot.accountId === "debt",
    );
    if (debt == null || debtSnapshot == null) {
      throw new Error("fixture has no debt account");
    }
    debt.currency = "USD";
    debtSnapshot.balance = -500;
    data.recurringFlows = [
      {
        id: "debt-payment",
        name: "Debt payment",
        fromAccountId: "current",
        toAccountId: "debt",
        amount: 500,
        currency: "GBP",
        conversion: {
          received: { amount: 625, currency: "USD" },
          fee: { amount: 10, currency: "GBP" },
          provider: "Broker",
        },
        frequency: "monthly",
        startDate: "2025-01-01",
      },
    ];
    data.plannedExpenditures = [];
    data.futureCashFlows = [];
    data.exchangeRateObservations = [
      {
        id: "usd-gbp-2026-01-01",
        fromCurrency: "USD",
        toCurrency: "GBP",
        rate: 0.8,
        validAt: "2026-01-01",
        acceptedAt: "2026-01-01T12:00:00Z",
        source: { kind: "manual", id: "test" },
      },
    ];

    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 0,
      annualCurrentExpenditure: 12_000,
      startDate: "2026-01-01",
      months: 1,
    });

    expect(projection[1]).toMatchObject({
      cashBalance: 9_592,
      totalBalance: 59_592,
    });
  });

  it("applies dated household changes and exposes each monthly cash-flow class", () => {
    const data = forecastData();
    data.planningCases = [
      { id: "case-a", name: "Case A", labels: [], checklistItems: [] },
      { id: "case-b", name: "Case B", labels: [], checklistItems: [] },
    ];
    data.recurringFlows.push(
      {
        id: "ordinary-bills",
        name: "Ordinary bills",
        fromAccountId: "current",
        amount: 800,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
      {
        id: "expired-cost",
        name: "Expired cost",
        fromAccountId: "current",
        amount: 600,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
        endDate: "2025-12-31",
      },
    );
    data.futureCashFlows = [
      {
        id: "commitment-a",
        name: "Commitment A",
        planningCaseId: "case-a",
        kind: "commitment",
        status: "active",
        changeability: "fixed",
        refundable: false,
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "payment-1",
            direction: "payment",
            fromAccountId: "current",
            dueDate: "2026-01-15",
            amount: 600,
            actuals: [],
          },
        ],
      },
      {
        id: "commitment-b",
        name: "Commitment B",
        planningCaseId: "case-b",
        kind: "commitment",
        status: "active",
        changeability: "variable",
        refundable: false,
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "payment-1",
            direction: "payment",
            fromAccountId: "current",
            dueDate: "2026-01-20",
            amount: 700,
            actuals: [],
          },
        ],
      },
      {
        id: "possible-choice",
        name: "Possible choice",
        kind: "decision",
        status: "considering",
        reversibility: "reversible",
        dependencyIds: [],
        alternativeToIds: [],
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "cash-flow-1",
            direction: "payment",
            fromAccountId: "current",
            expectedDate: "2026-01-18",
            minimumAmount: 200,
            expectedAmount: 400,
            maximumAmount: 900,
            actuals: [],
          },
        ],
      },
    ];
    data.forecastAssumptionSets = [
      {
        id: "household-baseline-v1",
        seriesId: "household-baseline",
        name: "Household baseline",
        version: 1,
        status: "active",
        createdAt: "2026-01-01T12:00:00Z",
        assumptions: [
          {
            id: "income-change",
            name: "Income change",
            kind: "income",
            startDate: "2026-01-01",
            endDate: "2026-02-28",
            monthlyChange: { minimum: 300, expected: 500, maximum: 700 },
            currency: "GBP",
            ownership: { kind: "personal", memberId: "primary" },
            accountId: "current",
            source: { kind: "manual-take-home" },
          },
          {
            id: "temporary-cost",
            name: "Temporary cost",
            kind: "expenditure",
            startDate: "2026-01-01",
            endDate: "2026-01-31",
            monthlyChange: { minimum: 100, expected: 200, maximum: 400 },
            currency: "GBP",
            ownership: { kind: "personal", memberId: "primary" },
            source: { kind: "manual" },
          },
        ],
      },
    ];

    const projection = buildRunwayForecast({
      repository: buildRepository(data),
      annualExpenditure: 24_000,
      annualCurrentExpenditure: 24_000,
      startDate: "2026-01-01",
      months: 2,
    });

    expect(projection[1]).toMatchObject({
      cashBalance: 9_500,
      monthlyBreakdown: {
        baselineExpenditure: 2_000,
        explicitIncomeChange: { minimum: 300, expected: 500, maximum: 700 },
        explicitExpenditureChange: {
          minimum: 100,
          expected: 200,
          maximum: 400,
        },
        externalIncome: 3_300,
        accountTransfers: 500,
        debtPayments: 0,
        ordinaryRecurringOutflowsCoveredByBaseline: 800,
        committedCashFlows: 1_300,
        selectedDecisionCashFlows: 0,
        possibleDecisions: { minimum: 200, expected: 400, maximum: 900 },
        spendingDrawdown: {
          cash: 0,
          liquid: 0,
          illiquid: 0,
          unfunded: 0,
        },
      },
    });
    expect(projection[2]?.monthlyBreakdown).toMatchObject({
      explicitIncomeChange: { expected: 500 },
      explicitExpenditureChange: { expected: 0 },
      committedCashFlows: 0,
      possibleDecisions: { expected: 0 },
    });

    // The £500 income change can fund only £500 of an £800 transfer.
    data.snapshots = data.snapshots.map((s) => ({ ...s, balance: 0 }));
    data.recurringFlows = data.recurringFlows
      .filter((f) => f.id === "isa-saving")
      .map((f) => ({ ...f, amount: 800 }));
    const rows = projectBalances({
      repository: buildRepository(data),
      startDate: "2026-01-01",
      months: 1,
      annualExpenditure: 0,
      includePlannedExpenditures: false,
    });
    // £200 of additional spending then comes from the ISA.
    expect(rows[1]?.accountBalances).toMatchObject({ current: 0, isa: 300 });
  });
});

it("charges a recurring bill to its source only when spending has no baseline", () => {
  const data = forecastData();
  data.recurringFlows.push({
    id: "rent",
    name: "Rent",
    amount: 800,
    currency: "GBP",
    frequency: "monthly",
    startDate: "2025-01-01",
    fromAccountId: "current",
  });
  const input = {
    repository: buildRepository(data),
    startDate: "2026-01-01",
    months: 1,
    includePlannedExpenditures: false,
  };
  const explicit = projectBalances({ ...input, annualExpenditure: null });
  const budget = projectBalances({ ...input, annualExpenditure: 9_600 });
  expect(explicit[1]?.balances.cashBalance).toBe(11_700);
  expect(budget[1]?.balances.cashBalance).toBe(11_700);
});

it("books earlier calendar receipts before later bills regardless of record order", () => {
  const data = forecastData();
  data.snapshots = [{ accountId: "current", date: "2026-01-01", balance: 20 }];
  data.recurringFlows = [];
  const rows = projectBalances({
    repository: buildRepository(data),
    startDate: "2026-01-01",
    months: 1,
    annualExpenditure: 120,
    includePlannedExpenditures: false,
    calendarMovements: [
      { accountId: "current", date: "2026-01-20", amount: -100 },
      { accountId: "current", date: "2026-01-10", amount: 100 },
    ],
  });
  expect(rows[1]?.accountBalances.current).toBe(10);
  expect(rows[1]?.monthlyBreakdown.spendingDrawdown.unfunded).toBe(0);
});
it.each([true, false])(
  "funds ISA saving from salary with transfer first = %s",
  (reverse) => {
    const data = forecastData();
    data.snapshots = data.snapshots.map((s) => ({ ...s, balance: 0 }));
    if (reverse) data.recurringFlows.reverse();
    const rows = projectBalances({
      repository: buildRepository(data),
      startDate: "2026-01-01",
      months: 1,
      annualExpenditure: 0,
      includePlannedExpenditures: false,
    });
    expect(rows[1]?.accountBalances).toMatchObject({ current: 2500, isa: 500 });
  },
);
