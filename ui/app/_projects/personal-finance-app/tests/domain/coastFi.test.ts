import { describe, expect, it } from "vitest";
import {
  type CoastFiInputs,
  calculateCoastFi,
  coastFiRetirementSchedule,
  coastPlanAsOf,
  retirementDateFromAges,
} from "@/app/_projects/personal-finance-app/domain/coastFi";

import { buildFiProjection } from "../../domain/portfolioReconciliation";

const valuationDate = "2026-01-01";
const finance: CoastFiInputs = {
  target: 750_000,
  fiCapital: 450_000,
  mortgageCashFlow: null,
  expectedRealReturn: 0.05,
  projection: [],
};

describe("calculateCoastFi", () => {
  it.each([
    {
      realReturn: 0.05,
      expectedTarget: 460_000,
      projectedAtRetirement: 733_000,
    },
    { realReturn: 0, expectedTarget: 750_000, projectedAtRetirement: 450_000 },
    {
      realReturn: -0.05,
      expectedTarget: 1_253_000,
      projectedAtRetirement: 269_000,
    },
  ])(
    "uses $realReturn real return on a portfolio with zero contributions",
    ({ realReturn, expectedTarget, projectedAtRetirement }) => {
      const result = calculateCoastFi(
        { ...finance, expectedRealReturn: realReturn },
        valuationDate,
        "2036-01-01",
      );
      expect(Math.round((result?.coastTarget ?? 0) / 1000) * 1000).toBe(
        expectedTarget,
      );
      expect(
        Math.round((result?.projectedAtRetirement ?? 0) / 1000) * 1000,
      ).toBe(projectedAtRetirement);
    },
  );

  it.each([
    { retirementDate: "2028-01-01", expectedReserve: 72_000 },
    { retirementDate: "2032-01-01", expectedReserve: 32_000 },
    { retirementDate: "2032-01-02", expectedReserve: 0 },
  ])(
    "keeps $expectedReserve of the mortgage reserve at $retirementDate",
    ({ retirementDate, expectedReserve }) => {
      const result = calculateCoastFi(
        {
          ...finance,
          target: 822_000,
          mortgageReserve: 72_000,
          mortgagePaymentsInTodaysMoney: [
            { date: "2028-01-01", amount: 40_000 },
            { date: "2032-01-01", amount: 32_000 },
          ],
        },
        valuationDate,
        retirementDate,
      );
      expect(result?.retirementTarget).toBe(750_000 + expectedReserve);
    },
  );

  it("finds the first date from which the continuing-savings balance can coast", () => {
    const projection = [
      { date: valuationDate, target: 750_000, projected: 450_000 },
      { date: "2027-01-01", target: 750_000, projected: 475_000 },
      { date: "2028-01-01", target: 750_000, projected: 515_000 },
      { date: "2029-01-01", target: 750_000, projected: 590_000 },
    ];
    expect(
      calculateCoastFi({ ...finance, projection }, valuationDate, "2036-01-01"),
    ).toMatchObject({ reached: false, projectedCoastDate: "2028-01-01" });
    expect(
      calculateCoastFi(
        { ...finance, fiCapital: 500_000 },
        valuationDate,
        "2036-01-01",
      ),
    ).toMatchObject({
      reached: true,
      projectedCoastDate: valuationDate,
      shortfall: 0,
    });
  });

  it("projects beyond the first FI date when a negative return delays coasting", () => {
    const expectedRealReturn = -0.05;
    const fiCapital = 900_000;
    const { projection, projectedFiDate } = buildFiProjection({
      startDate: valuationDate,
      target: 750_000,
      currentNetWorth: fiCapital,
      annualSavings: 100_000,
      expectedRealReturn,
      mortgageReserve: 0,
      payments: [],
    });
    expect(projectedFiDate).toBe(valuationDate);
    const result = calculateCoastFi(
      { ...finance, expectedRealReturn, fiCapital, projection },
      valuationDate,
      "2046-01-01",
    );
    expect(result?.reached).toBe(false);
    expect(result?.projectedCoastDate).toBe("2035-05-01");
  });

  it.each([
    { valuation: valuationDate, retirement: "2025-01-01", overrides: {} },
    { valuation: "not-a-date", retirement: "2036-01-01", overrides: {} },
    {
      valuation: valuationDate,
      retirement: "2036-01-01",
      overrides: { target: null },
    },
    {
      valuation: valuationDate,
      retirement: "2036-01-01",
      overrides: { fiCapital: null },
    },
    {
      valuation: valuationDate,
      retirement: "2036-01-01",
      overrides: { expectedRealReturn: -1 },
    },
  ])(
    "requires a usable portfolio and date range ($overrides)",
    ({ valuation, retirement, overrides }) => {
      expect(
        calculateCoastFi({ ...finance, ...overrides }, valuation, retirement),
      ).toBeNull();
    },
  );
});

describe("outstanding one-off costs", () => {
  it.each([
    ["2025-12-30", 0],
    [valuationDate, 0],
    ["2026-02-01", 10000],
    ["2036-01-01", 10000],
    ["2036-01-02", 10000],
  ] as const)(
    "reserves a payment on %s once, including bills beyond retirement",
    (date, reserve) => {
      const result = calculateCoastFi(
        {
          ...finance,
          expectedRealReturn: 0,
          scheduledCashFlows: [
            { date, amount: -10000 },
            { date, amount: 50000 },
          ],
        },
        valuationDate,
        "2036-01-01",
      );
      expect(result).toMatchObject({
        commitmentReserve: reserve,
        coastTarget: 750000 + reserve,
        projectedAtRetirement: 450000 - reserve,
      });
    },
  );

  it("uses the same reserve before payment and drops it once the projection pays the bill", () => {
    const input = {
      ...finance,
      fiCapital: 750000,
      expectedRealReturn: 0,
      scheduledCashFlows: [{ date: "2026-03-01", amount: -10000 }],
      projection: [
        { date: "2026-02-01", projected: 755000, target: 750000 },
        { date: "2026-03-01", projected: 750000, target: 750000 },
      ],
    };
    expect(coastFiRetirementSchedule(input, valuationDate)).toEqual([
      { coastDate: valuationDate, retirementDate: null },
      { coastDate: "2026-02-01", retirementDate: null },
      { coastDate: "2026-03-01", retirementDate: "2026-03-01" },
    ]);
    expect(calculateCoastFi(input, valuationDate, "2027-01-01")).toMatchObject({
      shortfall: 10000,
      projectedCoastDate: "2026-03-01",
    });
  });

  it("allows growth until the due date, then loses the return on the payment", () => {
    const result = calculateCoastFi(
      {
        ...finance,
        scheduledCashFlows: [{ date: "2027-01-01", amount: -10500 }],
      },
      valuationDate,
      "2028-01-01",
    );
    expect(result?.commitmentReserve).toBeCloseTo(
      10500 / 1.05 ** (365 / 365.2425),
      2,
    );
    expect(result?.projectedAtRetirement).toBeCloseTo(
      450000 * 1.05 ** (730 / 365.2425) - 10500 * 1.05 ** (365 / 365.2425),
      2,
    );
  });
});

describe("coastFiRetirementSchedule", () => {
  it("solves for retirement separately at each savings stop, including coasting now", () => {
    const portfolio = {
      ...finance,
      projection: [
        { date: "2027-01-01", target: 750_000, projected: 475_000 },
        { date: "2028-01-01", target: 750_000, projected: 515_000 },
      ],
    };
    expect(coastFiRetirementSchedule(portfolio, valuationDate)).toEqual([
      { coastDate: valuationDate, retirementDate: "2036-07-01" },
      { coastDate: "2027-01-01", retirementDate: "2036-06-01" },
      { coastDate: "2028-01-01", retirementDate: "2035-10-01" },
    ]);
  });

  it.each([0, -0.05])(
    "keeps unreachable starts and stops at immediate FI (%s)",
    (expectedRealReturn) => {
      expect(
        coastFiRetirementSchedule(
          {
            ...finance,
            expectedRealReturn,
            projection: [
              { date: "2026-02-01", projected: 750_000, target: 750_000 },
              { date: "2026-03-01", projected: 810_000, target: 750_000 },
            ],
          },
          valuationDate,
        ),
      ).toEqual([
        { coastDate: valuationDate, retirementDate: null },
        { coastDate: "2026-02-01", retirementDate: "2026-02-01" },
      ]);
    },
  );

  it("can reach FI as mortgage payments end even without growth", () => {
    expect(
      coastFiRetirementSchedule(
        {
          ...finance,
          fiCapital: 700_000,
          expectedRealReturn: 0,
          mortgageReserve: 50_000,
          mortgagePaymentsInTodaysMoney: [
            { date: "2028-01-01", amount: 50_000 },
          ],
        },
        valuationDate,
      ),
    ).toEqual([{ coastDate: valuationDate, retirementDate: "2028-02-01" }]);
  });
});

describe("retirementDateFromAges", () => {
  it.each([
    ["35", "", null],
    ["-1", "65", null],
    ["35", "121", null],
    ["35", "65", "2056-12-08"],
    ["65", "65", "2026-12-08"],
    ["", "65", null],
    ["35.5", "65", null],
    ["65", "35", null],
  ])(
    "converts age %s to a retirement age of %s",
    (currentAge, retirementAge, expected) => {
      expect(
        retirementDateFromAges("2026-12-08", currentAge, retirementAge),
      ).toBe(expected);
    },
  );
});

it("uses the birthday month for a future retirement but keeps today for immediate retirement", () => {
  expect(retirementDateFromAges(valuationDate, "30", "60", "1995-06")).toBe(
    "2055-06-01",
  );
  expect(retirementDateFromAges(valuationDate, "30", "30", "1995-06")).toBe(
    valuationDate,
  );
});

it("keeps missing balances unknown even when a payment falls due", () => {
  const plan = coastPlanAsOf(
    {
      ...finance,
      fiCapital: null,
      scheduledCashFlows: [{ date: "2026-01-03", amount: -500 }],
    },
    valuationDate,
    "2026-01-07",
  );
  expect(plan.finance.fiCapital).toBeNull();
  expect(coastFiRetirementSchedule(plan.finance, plan.start)).toEqual([]);
});

describe("Coast FI planning today", () => {
  it("credits completed months once and reserves payments across the partial month", () => {
    const next = coastPlanAsOf(
      {
        ...finance,
        expectedRealReturn: 0,
        target: 500000,
        projection: [
          { date: "2026-02-01", projected: 460000, target: 500000 },
          { date: "2026-03-01", projected: 505000, target: 500000 },
        ],
        scheduledCashFlows: [
          { date: "2026-02-01", amount: -1000 },
          { date: "2026-02-05", amount: -2000 },
          { date: "2026-02-06", amount: 8000 },
          { date: "2026-02-20", amount: -3000 },
        ],
      },
      valuationDate,
      "2026-02-09",
    );
    expect(next.finance.fiCapital).toBe(458000);
    expect(
      calculateCoastFi(next.finance, next.start, "2035-07-01"),
    ).toMatchObject({
      shortfall: 45000,
      commitmentReserve: 3000,
      projectedCoastDate: "2026-03-01",
    });
    expect(
      coastFiRetirementSchedule(next.finance, next.start).map(
        (p) => p.coastDate,
      ),
    ).toEqual(["2026-02-09", "2026-03-01"]);
  });
  it("can meet a later retirement target while missing an earlier one", () => {
    const plan = coastPlanAsOf(finance, valuationDate, "2026-12-14");
    expect(calculateCoastFi(plan.finance, plan.start, "2026-12-13")).toBeNull();
    expect(
      calculateCoastFi(plan.finance, plan.start, "2030-01-01")?.reached,
    ).toBe(false);
    expect(
      calculateCoastFi(plan.finance, plan.start, "2040-01-01")?.reached,
    ).toBe(true);
  });
});

it("reserves instalments at opening but not on a completed coast row", () => {
  const date = "2026-02-01";
  const plan = {
    ...finance,
    target: 110,
    fiCapital: 100,
    expectedRealReturn: 0,
    mortgageReserve: 10,
    mortgagePaymentsInTodaysMoney: [{ date, amount: 10 }],
    projection: [{ date, projected: 100, target: 100 }],
  };
  const rolled = coastPlanAsOf(plan, valuationDate, date);
  expect(calculateCoastFi(rolled.finance, date, date)?.retirementTarget).toBe(
    100,
  );
  expect(coastFiRetirementSchedule(plan, valuationDate)).toEqual([
    { coastDate: valuationDate, retirementDate: "2026-03-01" },
    { coastDate: date, retirementDate: date },
  ]);
});
