import { describe, expect, it } from "vitest";
import {
  compareHousingStrategy,
  type HousingPlanningPosition,
  type HousingStrategyAssumptions,
} from "@/personal-finance-app/domain";
import { projectHousingCosts } from "@/personal-finance-app/domain/housingCostProjection";

const position: HousingPlanningPosition = {
  asOfDate: "2026-01-01",
  totalNetWorth: 500_000,
  withdrawalCapital: 300_000,
  homeValue: 400_000,
  mortgageBalance: 200_000,
  homeEquity: 200_000,
  annualNonHousingExpenditure: 24_000,
  annualInvestableIncome: 48_000,
  annualMortgageExpenditureRemoved: 0,
  expectedRealReturn: 0.04,
  withdrawalRate: 0.04,
  mortgagePayoffDate: "2046-01-01",
};

function assumptions(
  overrides: Partial<HousingStrategyAssumptions>,
): HousingStrategyAssumptions {
  return {
    kind: "stay",
    moveDate: "2026-01-01",
    salePrice: 0,
    mortgageSettlement: 0,
    transactionCosts: 0,
    taxesAndFees: 0,
    replacementHousingCost: 0,
    annualRent: 0,
    annualOwnershipCost: 6_000,
    annualBorrowingCost: 0,
    equityReleaseAdvance: 0,
    ...overrides,
  };
}

describe("projectHousingCosts", () => {
  it("reduces net worth by interest and fees while principal reduces mortgage debt", () => {
    const currentPosition = {
      ...position,
      mortgagePayments: [
        {
          accountId: "mortgage",
          date: "2026-02-01",
          openingBalance: 200_000,
          principal: 500,
          interest: 750,
          fees: 20,
        },
      ],
    };
    const outcome = compareHousingStrategy(
      currentPosition,
      assumptions({ annualOwnershipCost: 0 }),
    );

    expect(
      projectHousingCosts(currentPosition, outcome, position.asOfDate, 1).at(
        -1,
      ),
    ).toEqual({
      date: "2026-02-01",
      netWorth: 499_230,
      mortgageDebt: 199_500,
      cumulativeInterest: 750,
    });
  });

  it("uses the scheduled balance and clears stale debt after the final payment", () => {
    const currentPosition = {
      ...position,
      mortgageBalance: 300,
      mortgagePayments: [
        {
          accountId: "mortgage",
          date: "2026-01-01",
          openingBalance: 200,
          principal: 150,
          interest: 0,
          fees: 0,
        },
        {
          accountId: "mortgage",
          date: "2026-02-01",
          openingBalance: 50,
          principal: 50,
          interest: 0,
          fees: 0,
        },
      ],
    };
    const outcome = compareHousingStrategy(
      currentPosition,
      assumptions({ annualOwnershipCost: 0 }),
    );

    expect(
      projectHousingCosts(currentPosition, outcome, "2026-03-01", 0)[0],
    ).toMatchObject({ mortgageDebt: 0 });
  });

  it("includes interest and fees due on the projection start date", () => {
    const currentPosition = {
      ...position,
      mortgageBalance: 200,
      mortgagePayments: [
        {
          accountId: "mortgage",
          date: position.asOfDate,
          openingBalance: 200,
          principal: 150,
          interest: 10,
          fees: 9,
        },
      ],
    };
    const outcome = compareHousingStrategy(
      currentPosition,
      assumptions({ annualOwnershipCost: 0 }),
    );

    expect(
      projectHousingCosts(currentPosition, outcome, position.asOfDate, 0)[0],
    ).toEqual({
      date: position.asOfDate,
      netWorth: 499_981,
      mortgageDebt: 50,
      cumulativeInterest: 10,
    });
  });

  it("deducts mortgage charges incurred before a future projection starts", () => {
    const currentPosition = {
      ...position,
      mortgageBalance: 200,
      mortgagePayments: [
        {
          accountId: "mortgage",
          date: "2026-01-15",
          openingBalance: 200,
          principal: 50,
          interest: 10,
          fees: 2,
        },
        {
          accountId: "mortgage",
          date: "2026-02-01",
          openingBalance: 150,
          principal: 50,
          interest: 20,
          fees: 3,
        },
      ],
    };
    const outcome = compareHousingStrategy(
      currentPosition,
      assumptions({ annualOwnershipCost: 0 }),
    );

    expect(
      projectHousingCosts(currentPosition, outcome, "2026-02-01", 0)[0],
    ).toEqual({
      date: "2026-02-01",
      netWorth: 499_965,
      mortgageDebt: 100,
      cumulativeInterest: 20,
    });
  });

  it("counts interest once whether paid or rolled into the refinanced mortgage", () => {
    const refinancing = assumptions({
      kind: "equity-release",
      equityReleaseAdvance: 40_000,
      equityReleaseAnnualRate: 0.06,
      annualOwnershipCost: 0,
    });
    const rolled = compareHousingStrategy(position, refinancing);
    const paid = compareHousingStrategy(position, {
      ...refinancing,
      annualBorrowingCost: 14_400,
    });
    const rolledPath = projectHousingCosts(
      position,
      rolled,
      position.asOfDate,
      2,
    );
    const paidPath = projectHousingCosts(position, paid, position.asOfDate, 2);

    expect(rolledPath[0]).toMatchObject({
      netWorth: 500_000,
      mortgageDebt: 240_000,
    });
    expect(rolledPath[1]?.netWorth).toBe(paidPath[1]?.netWorth);
    expect(rolledPath[2]).toMatchObject({
      netWorth: 497_594,
      mortgageDebt: 242_406,
      cumulativeInterest: 2406,
    });
    expect(paidPath[2]).toMatchObject({
      netWorth: 497_600,
      mortgageDebt: 240_000,
      cumulativeInterest: 2400,
    });
  });
});

describe("compareHousingStrategy", () => {
  it("keeps all home equity in net worth but none in withdrawal capital when staying", () => {
    const result = compareHousingStrategy(position, assumptions({}));

    expect(result.totalNetWorth).toBe(500_000);
    expect(result.retainedEquity).toBe(200_000);
    expect(result.releasedCapital).toBe(0);
    expect(result.withdrawalCapital).toBe(300_000);
    expect(result.fiTarget).toBe(750_000);
    expect(result.timeline).toEqual([
      {
        startDate: "2026-01-01",
        endDate: "2046-01-01",
        housingState: "Own current home with mortgage",
      },
      {
        startDate: "2046-01-01",
        endDate: null,
        housingState: "Own current home after mortgage payoff",
      },
    ]);
  });

  it("settles the mortgage and releases sale proceeds into FI capital", () => {
    const result = compareHousingStrategy(
      position,
      assumptions({
        kind: "sell-and-rent",
        moveDate: "2027-01-01",
        salePrice: 410_000,
        mortgageSettlement: 195_000,
        transactionCosts: 8_000,
        taxesAndFees: 2_000,
        annualRent: 18_000,
        annualOwnershipCost: 0,
      }),
    );

    expect(result.releasedCapital).toBe(205_000);
    expect(result.retainedEquity).toBe(0);
    expect(result.totalNetWorth).toBe(505_000);
    expect(result.withdrawalCapital).toBeGreaterThan(529_000);
    expect(result.annualExpenditure).toBe(42_000);
    expect(result.timeline).toEqual([
      {
        startDate: "2026-01-01",
        endDate: "2027-01-01",
        housingState: "Own current home until the move completes",
      },
      {
        startDate: "2027-01-01",
        endDate: null,
        housingState: "Rent after sale and mortgage settlement",
      },
    ]);
  });

  it("retains the replacement home and releases only surplus downsizing equity", () => {
    const result = compareHousingStrategy(
      position,
      assumptions({
        kind: "downsize",
        salePrice: 400_000,
        mortgageSettlement: 200_000,
        transactionCosts: 10_000,
        taxesAndFees: 5_000,
        replacementHousingCost: 150_000,
        annualOwnershipCost: 4_000,
      }),
    );

    expect(result.releasedCapital).toBe(35_000);
    expect(result.retainedEquity).toBe(150_000);
    expect(result.totalNetWorth).toBe(485_000);
    expect(result.withdrawalCapital).toBe(335_000);
    expect(result.timeline).toEqual([
      {
        startDate: "2026-01-01",
        endDate: null,
        housingState: "Own replacement home after sale and mortgage settlement",
      },
    ]);
  });

  it("deducts negative equity and fees from the portfolio and checks liquidity separately", () => {
    const sale = assumptions({
      kind: "sell-and-rent",
      salePrice: 175_000,
      mortgageSettlement: 200_000,
      transactionCosts: 2_500,
    });
    const result = compareHousingStrategy(
      { ...position, liquidCapital: 30_000 },
      sale,
    );

    expect(result).toMatchObject({
      negativeEquity: 25_000,
      cashRequired: 27_500,
      releasedCapital: 0,
      fundingShortfall: false,
      totalNetWorth: 272_500,
      withdrawalCapital: 272_500,
    });
    expect(
      compareHousingStrategy({ ...position, liquidCapital: 10_000 }, sale),
    ).toMatchObject({
      fundingShortfall: true,
      projectedFiDate: null,
    });
  });

  it("reports equity-release costs above the advance as completion cash", () => {
    const result = compareHousingStrategy(
      { ...position, liquidCapital: 10_000 },
      assumptions({
        kind: "equity-release",
        equityReleaseAdvance: 1_000,
        transactionCosts: 3_000,
        taxesAndFees: 2_000,
      }),
    );

    expect(result).toMatchObject({
      releasedCapital: 0,
      cashRequired: 4_000,
      withdrawalCapital: 296_000,
      totalNetWorth: 495_000,
      fundingShortfall: false,
    });
  });

  it("reports a funding shortfall before clamping unavailable equity", () => {
    const downsize = compareHousingStrategy(
      position,
      assumptions({
        kind: "downsize",
        salePrice: 400_000,
        mortgageSettlement: 200_000,
        replacementHousingCost: 250_000,
      }),
    );
    const equityRelease = compareHousingStrategy(
      position,
      assumptions({
        kind: "equity-release",
        equityReleaseAdvance: 250_000,
      }),
    );

    expect(downsize.releasedCapital).toBe(0);
    expect(downsize.fundingShortfall).toBe(true);
    expect(equityRelease.retainedEquity).toBe(0);
    expect(equityRelease.fundingShortfall).toBe(true);
  });

  it("uses current savings before a move and released mortgage cost after it", () => {
    const result = compareHousingStrategy(
      {
        ...position,
        annualInvestableIncome: 55_000,
        annualMortgageExpenditureRemoved: 7_000,
      },
      assumptions({
        kind: "sell-and-rent",
        moveDate: "2027-01-01",
        salePrice: 400_000,
        mortgageSettlement: 200_000,
        annualOwnershipCost: 0,
      }),
    );

    expect(result.annualSavings).toBe(31_000);
    expect(result.withdrawalCapital).toBeCloseTo(536_436.88, 2);
  });

  it("defines equity release as new borrowing, not a net-worth gain", () => {
    const result = compareHousingStrategy(
      position,
      assumptions({
        kind: "equity-release",
        transactionCosts: 3_000,
        taxesAndFees: 2_000,
        equityReleaseAdvance: 80_000,
        annualBorrowingCost: 5_000,
      }),
    );

    expect(result.releasedCapital).toBe(75_000);
    expect(result.retainedEquity).toBe(120_000);
    expect(result.totalNetWorth).toBe(495_000);
    expect(result.withdrawalCapital).toBe(375_000);
    expect(result.annualSpendingAtStart).toBe(35_000);
    expect(result.annualExpenditure).toBe(30_000);
  });

  it("treats an equity-release mortgage payment as finite spending", () => {
    const result = compareHousingStrategy(
      { ...position, expectedRealReturn: 0 },
      assumptions({
        kind: "equity-release",
        equityReleaseAdvance: 40_000,
        equityReleaseAnnualRate: 0,
        annualOwnershipCost: 0,
        annualBorrowingCost: 24_000,
      }),
    );

    expect(result).toMatchObject({
      annualSpendingAtStart: 48_000,
      annualExpenditure: 24_000,
      fiTarget: 600_000,
      projectedFiDate: "2046-11-01",
      yearsToFi: 250 / 12,
    });
  });

  it("withholds current Stay spending when mortgage cash is unknown", () => {
    const result = compareHousingStrategy(
      { ...position, annualMortgageCashRequired: undefined },
      assumptions({}),
    );

    expect(result.annualSpendingAtStart).toBeNull();
    expect(result.annualExpenditure).toBe(30_000);
  });

  it("shows how valuation uncertainty changes equity without changing future sale assumptions", () => {
    const uncertainPosition = {
      ...position,
      homeValueRange: { lower: 370_000, upper: 430_000 },
      homeEquityRange: { lower: 170_000, upper: 230_000 },
    };
    const stay = compareHousingStrategy(uncertainPosition, assumptions({}));
    const sale = compareHousingStrategy(
      uncertainPosition,
      assumptions({
        kind: "sell-and-rent",
        salePrice: 410_000,
        mortgageSettlement: 200_000,
        annualOwnershipCost: 0,
      }),
    );

    expect(stay.valuationSensitivity).toEqual({
      homeEquity: { lower: 170_000, upper: 230_000 },
      totalNetWorth: { lower: 470_000, upper: 530_000 },
    });
    expect(sale.valuationSensitivity.totalNetWorth).toEqual({
      lower: 510_000,
      upper: 510_000,
    });
    expect(sale.salePrice).toBe(410_000);
  });
});
