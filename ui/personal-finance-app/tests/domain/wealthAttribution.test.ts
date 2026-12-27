import { describe, expect, it } from "vitest";
import type {
  NetWorthAccountConversion,
  NetWorthDataPoint,
} from "../../domain/assetTrackerViews";
import type { PerformanceSeries } from "../../domain/historicalPerformance";
import { purchasingPower, wealthBridge } from "../../domain/wealthAttribution";

const start = "2018-01-01";
const end = "2018-02-01";
function series(
  group: PerformanceSeries["group"],
  closing: number,
): PerformanceSeries {
  return {
    group,
    accountCount: 1,
    excludedAccountCount: 0,
    accountIds: [group],
    includesEstimatedCashInterest: group === "cash",
    points: [
      { date: start, totalReturn: 0 },
      { date: end, totalReturn: 0.1 },
    ],
    balances: [
      { date: start, balance: 100 },
      { date: end, balance: closing },
    ],
    externalFlows: [],
  };
}

function conversion(
  accountId: string,
  nativeValue: number,
  convertedValue: number,
): NetWorthAccountConversion {
  return {
    accountId,
    accountName: accountId,
    nativeCurrency: "USD",
    nativeValue,
    convertedValue,
    rates: [],
    issues: [],
  };
}

function point(
  date: string,
  total: number,
  accounts: NetWorthAccountConversion[],
): NetWorthDataPoint {
  return {
    date,
    total,
    conversion: {
      targetCurrency: "GBP",
      status: "complete",
      partialTotal: total,
      accounts,
    },
  };
}

describe("wealth attribution", () => {
  const period = {
    startDate: start,
    endDate: end,
    openingNetWorth: 100,
    closingNetWorth: 200,
    income: 300,
    personalCapitalFlow: 50,
    debtPrincipalFlow: 20,
    externalCapitalFlow: 30,
    netCapitalFlow: 80,
    retainedIncomeSource: "recorded-flows" as const,
    valuationGain: 20,
    expenditure: 250,
    currentExpenditure: 270,
    days: 31,
    annualizedExpenditure: 3000,
    annualizedCurrentExpenditure: 3240,
  };
  const history = [
    { date: start, total: 100 },
    { date: end, total: 200 },
  ];

  it("separates interest, revaluation and net gains without adding the combined portfolio twice", () => {
    const stocks = series("stocks", 193);
    stocks.externalFlows = [
      { date: start, amount: 20 },
      { date: end, amount: 80 },
    ];
    const result = wealthBridge(
      [period],
      history,
      [
        series("financial", 200),
        stocks,
        series("cash", 102),
        series("property", 105),
      ],
      "GBP",
    );
    expect(result?.rows.map((row) => row.amount)).toEqual([
      100, 30, 20, 30, 2, 13, 5, 0, 0, 200,
    ]);
    expect(result?.uncertain).toBe(0);
  });

  it("isolates foreign exchange on the closing holding and skips unusable rates", () => {
    const before = conversion("stocks", 125, 100);
    const after = conversion("stocks", 135, 120);
    const result = wealthBridge(
      [period],
      [
        point(start, 100, [
          before,
          conversion("empty", 0, 0),
          conversion("change", 10, 5),
        ]),
        point(end, 200, [
          after,
          conversion("empty", 20, 16),
          conversion("new", 100, 80),
          { ...after, accountId: "local", nativeCurrency: "GBP" },
          { ...after, accountId: "change", nativeCurrency: "EUR" },
          { ...after, nativeValue: null },
          { ...after, convertedValue: null },
          { ...after, nativeCurrency: null },
        ]),
      ],
      [series("stocks", 120)],
      "GBP",
    );
    expect(result?.rows.slice(5, 9).map((row) => row.amount)).toEqual([
      8, 0, 12, 0,
    ]);
  });

  it("keeps gains with missing endpoints, new capital and account closures unattributed", () => {
    const group = series("stocks", 120);
    const result = wealthBridge(
      [period],
      history,
      [
        { ...group, points: [] },
        { ...group, points: group.points.slice(1) },
        { ...group, balances: group.balances.slice(1) },
        { ...group, balances: group.balances.slice(0, 1) },
        { ...group, closureDates: [end] },
      ],
      "GBP",
    );
    expect(result?.rows.at(-2)?.amount).toBe(20);
    const incomplete = point(end, 200, []);
    if (incomplete.conversion) incomplete.conversion.status = "incomplete";
    expect(
      wealthBridge(
        [period],
        [point(start, 100, []), incomplete],
        [group],
        "GBP",
      )?.uncertain,
    ).toBe(1);
    expect(
      wealthBridge(
        [period],
        [{ date: start, total: 100 }, point(end, 200, [])],
        [group],
        "GBP",
      )?.uncertain,
    ).toBe(1);
  });

  it("preserves documented principal and external money across gaps and mixed estimates", () => {
    const result = wealthBridge(
      [
        period,
        {
          ...period,
          startDate: "2018-03-01",
          endDate: "2018-04-01",
          openingNetWorth: 225,
          closingNetWorth: 325.15,
          retainedIncomeSource: "mixed",
          cumulativePrincipal: 0.15,
        },
      ],
      history,
      [],
      "GBP",
    );
    expect(result?.gaps).toBe(1);
    expect(result?.uncertain).toBe(1);
    expect(result?.rows.map((r) => r.amount)).toEqual([
      100, 30, 40.15, 60, 0, 0, 0, 0, 95, 325.15,
    ]);
    expect(result?.rows.at(-2)?.to).toBe(325.15);
  });

  it("settles each displayed amount before computing the unexplained pennies", () => {
    const result = wealthBridge(
      [
        {
          ...period,
          personalCapitalFlow: 50.004,
          externalCapitalFlow: 30.004,
          closingNetWorth: 180.008,
        },
      ],
      history,
      [],
      "GBP",
    );
    expect(result?.rows.at(-2)).toEqual({
      label: "Unattributed",
      amount: 0.01,
      from: 180,
      to: 180.01,
    });
  });

  it("leaves missing and closed-account movements unexplained", () => {
    const history: NetWorthDataPoint[] = [
      { date: start, total: 100 },
      { date: end, total: null },
    ];
    const bridge = wealthBridge([period], history, [], "GBP");
    if (!bridge) throw new Error("Missing bridge");
    expect(bridge.rows.map((r) => r.amount)).toEqual([
      100, 30, 20, 30, 0, 0, 0, 0, 20, 200,
    ]);
    expect(bridge.uncertain).toBe(1);
    const fallback = wealthBridge(
      [{ ...period, retainedIncomeSource: "balance-change" }],
      [],
      [],
      "GBP",
    );
    if (!fallback) throw new Error("Missing fallback");
    expect(fallback.rows.at(-2)?.amount).toBe(50);
  });
  it("separates property funding and avoids assigning balance-only gains to market performance", () => {
    const bridge = wealthBridge(
      [{ ...period, propertyFunding: 25 }],
      [],
      [],
      "GBP",
    );
    expect(bridge?.rows.slice(1, 4).map((r) => r.amount)).toEqual([5, 25, 20]);
    const points = purchasingPower(
      [{ ...period, retainedIncomeSource: "balance-change" }, period],
      "GBP",
    ).points;
    expect(points[0]?.income).toEqual(points[1]?.income);
    expect(points[0]?.change).toBeUndefined();
  });
  it.each([
    { partialPayPeriod: true, days: 1 },
    { propertyFunding: 500, personalCapitalFlow: 500 },
    { currentExpenditure: -100, personalCapitalFlow: 420 },
  ])(
    "leaves a gap rather than extrapolating $days days or unexplained saving",
    (changes) => {
      const point = purchasingPower([{ ...period, ...changes }], "GBP")
        .points[0];
      expect(point?.gap).toBeTruthy();
      expect(point?.saved).toBeUndefined();
      expect(point?.spending).toBeUndefined();
      expect(point?.income == null).toBe("partialPayPeriod" in changes);
    },
  );
  it("reconciles pay, spending and saving in the same purchasing power", () => {
    const row = purchasingPower([period], "GBP").points[0];
    if (!row) throw new Error("Missing row");
    expect(row.income).toBeGreaterThan(0);
    if (row.spending == null) throw new Error("Missing CPIH coverage");
    expect(row.income - row.spending).toBeCloseTo(row.saved);
    expect(purchasingPower([period], "USD").reference).toBeUndefined();
  });
});
