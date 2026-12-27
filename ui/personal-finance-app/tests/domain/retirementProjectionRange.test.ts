import { describe, expect, it } from "vitest";
import {
  compareRetirementProjectionRanges,
  type RetirementAssumptionSet,
  type RetirementCapitalAccount,
  type RetirementProjectionFacts,
} from "@/personal-finance-app/domain";

const assumptions = [
  {
    id: "conservative",
    name: "Conservative",
    annualReturn: 0.02,
    annualInflation: 0.04,
    annualSpendingChange: 0.01,
    annualFeeRate: 0.01,
    longevityYears: 35,
    earlyReturnShock: -0.2,
    earlyReturnShockYears: 2,
  },
  {
    id: "central",
    name: "Central",
    annualReturn: 0.05,
    annualInflation: 0.025,
    annualSpendingChange: 0,
    annualFeeRate: 0.005,
    longevityYears: 35,
    earlyReturnShock: 0,
    earlyReturnShockYears: 0,
  },
  {
    id: "optimistic",
    name: "Optimistic",
    annualReturn: 0.07,
    annualInflation: 0.02,
    annualSpendingChange: -0.005,
    annualFeeRate: 0.003,
    longevityYears: 35,
    earlyReturnShock: 0,
    earlyReturnShockYears: 0,
  },
] satisfies [
  RetirementAssumptionSet,
  RetirementAssumptionSet,
  RetirementAssumptionSet,
];

function account(
  overrides: Partial<RetirementCapitalAccount> &
    Pick<RetirementCapitalAccount, "id" | "name" | "balance">,
): RetirementCapitalAccount {
  return {
    provider: "Test provider",
    assetType: "stocks",
    liquidity: "liquid",
    taxWrapper: "isa",
    expectedAnnualReturn: 0.05,
    accessPolicy: {
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: { kind: "tax-free" },
      canFundOrdinarySpending: true,
    },
    ...overrides,
  };
}

function facts(): RetirementProjectionFacts {
  return {
    startDate: "2027-01-01",
    plannedRetirementDate: "2035-01-01",
    annualSpending: 36_000,
    annualNetEmploymentIncome: 42_000,
    delayedIncomeAnnual: 12_000,
    delayedIncomeStartDate: "2040-01-01",
    accounts: [
      account({ id: "isa", name: "ISA", balance: 500_000 }),
      account({
        id: "pension",
        name: "Pension",
        balance: 200_000,
        taxWrapper: "pension",
        liquidity: "illiquid",
        accessPolicy: {
          accessibleFromDate: "2035-01-01",
          accessDelayMonths: 0,
          withdrawalFeeRate: 0,
          taxTreatment: { kind: "fixed-rate", rate: 0.2 },
          canFundOrdinarySpending: true,
        },
      }),
    ],
    withdrawalOrder: ["isa", "pension"],
  };
}

describe("compareRetirementProjectionRanges", () => {
  it("uses the first named set when there is no central set and rejects an empty set", () => {
    const input = { facts: facts(), pathOptions: { lowerIncomeRate: 0.5 } };
    const result = compareRetirementProjectionRanges({
      ...input,
      assumptionSets: [assumptions[2], assumptions[0]],
    });
    expect(result.centralForecast.assumption).toEqual(assumptions[2]);
    expect(result.centralForecast.forecast.points.at(-1)?.date).toEqual(
      result.pathComparisons[0]?.timeline.at(-1)?.date,
    );
    expect(() =>
      compareRetirementProjectionRanges({ ...input, assumptionSets: [] }),
    ).toThrow(/At least one retirement assumption/);
  });

  it.each([
    ["2026-03-01", 2, false],
    ["2026-03-30", 2, false],
    ["2026-02-28", 1, false],
    ["2026-01-31", 0, false],
    ["2026-03-01", 1, true],
    ["2026-03-30", 1, true],
    ["2026-02-28", 0, true],
    ["2026-01-31", 0, true],
  ] as const)(
    "pays full salary and both pension contributions only at month-end forecast dates before %s (%i payments, snapshot %s)",
    (retirement, fullMonths, openingSnapshot) => {
      const input = facts();
      input.openingSnapshot = openingSnapshot;
      input.startDate = "2026-01-31";
      input.plannedRetirementDate = retirement;
      input.annualSpending = 12000;
      input.annualNetEmploymentIncome = 12000;
      input.delayedIncomeAnnual = 0;
      input.withdrawalOrder = ["isa"];
      input.contributionPlans = [
        {
          accountId: "pension",
          annualEmployeeGross: 1200,
          annualEmployer: 600,
        },
      ];
      const result = compareRetirementProjectionRanges({
        facts: input,
        assumptionSets: assumptions
          .filter(({ id }) => id === "central")
          .map((assumption) => ({
            ...assumption,
            annualReturn: 0,
            annualInflation: 0,
            annualFeeRate: 0,
          })),
        pathOptions: { lowerIncomeRate: 0.5 },
      });
      const payments = openingSnapshot ? 120 : 121;
      const after = payments - fullMonths;
      expect(
        result.pathComparisons.map(({ outcomes }) => outcomes[0]),
      ).toMatchObject([
        {
          liquidWithdrawalCapital: 500000 - 1000 * after,
          restrictedPensionCapital: 200000 + fullMonths * 150,
        },
        {
          liquidWithdrawalCapital: 500000,
          restrictedPensionCapital: 200000 + payments * 150,
        },
        {
          liquidWithdrawalCapital: 500000 - 500 * after,
          restrictedPensionCapital: 200000 + fullMonths * 150 + after * 75,
        },
      ]);
    },
  );

  it("counts only funded months and measures delays and inflation on actual payment dates", () => {
    const input = facts();
    input.openingSnapshot = true;
    input.plannedRetirementDate = input.startDate;
    input.annualSpending = 12000;
    input.accounts = [account({ id: "isa", name: "ISA", balance: 1000 })];
    input.withdrawalOrder = ["isa"];
    input.delayedIncomeAnnual = 1200;
    input.delayedIncomeStartDate = "2027-03-01";
    const growth = 1.001 ** 12 - 1;
    const result = compareRetirementProjectionRanges({
      facts: input,
      assumptionSets: [
        {
          ...assumptions[1],
          annualReturn: 0,
          annualFeeRate: 0,
          annualInflation: growth,
        },
      ],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    const stop = result.assumptionComparisons[0];
    expect(stop?.outcomes[0]).toMatchObject({
      accessibleCapitalExhaustionDate: "2027-03-01",
      cashRunwayMonths: 1,
    });
    expect(stop?.timeline[0]).toMatchObject({
      date: input.startDate,
      accessibleCapital: 1000,
      cumulativeShortfall: 0,
    });
    expect(stop?.timeline[1]?.cumulativeShortfall).toBe(0);
    expect(stop?.timeline[2]?.cumulativeShortfall).toBeCloseTo(
      901 / 1.001 ** 2,
    );
    expect(stop?.timeline[3]?.cumulativeShortfall).toBeCloseTo(
      901 / 1.001 ** 2 + 902 / 1.001 ** 3,
    );
    expect(stop?.effects.delayedIncome).toBe(-100);
    expect(stop?.effects.inflation).toBeCloseTo(
      240000 - (1000 * (1.001 ** 240 - 1)) / 0.001,
    );
  });

  it.each([
    [1, 630000],
    [0, 700000],
  ])(
    "applies a market shock for exactly %i years after the opening valuation",
    (years, expected) => {
      const input = facts();
      input.openingSnapshot = true;
      input.annualSpending = 0;
      input.annualNetEmploymentIncome = 0;
      input.delayedIncomeAnnual = 0;
      const result = compareRetirementProjectionRanges({
        facts: input,
        assumptionSets: [
          {
            ...assumptions[1],
            annualReturn: 0,
            annualFeeRate: 0,
            earlyReturnShock: -0.1,
            earlyReturnShockYears: years,
          },
        ],
        pathOptions: { lowerIncomeRate: 0.5 },
      });
      expect(
        result.assumptionComparisons[0]?.outcomes[0]?.totalNetWorth,
      ).toBeCloseTo(expected, 0);
    },
  );

  it("uses each scenario’s inflation and keeps all work choices on the central horizon", () => {
    const input = facts();
    input.openingSnapshot = true;
    input.annualSpending = 0;
    input.annualNetEmploymentIncome = 0;
    input.delayedIncomeAnnual = 0;
    const central = { ...assumptions[1], annualReturn: 0, annualFeeRate: 0 };
    const result = compareRetirementProjectionRanges({
      facts: input,
      assumptionSets: [
        {
          ...central,
          id: "flat",
          name: "Flat prices",
          annualInflation: 0,
          longevityYears: 30,
        },
        central,
      ],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    const [flat, standard] = result.assumptionComparisons;
    expect(flat?.timeline.at(-1)?.date).toBe("2057-01-01");
    expect(flat?.timeline[12]?.accessibleCapital).toBe(500_000);
    expect(standard?.timeline[12]?.accessibleCapital).toBeCloseTo(
      500_000 / 1.025,
    );
    expect(standard?.timeline[12]?.restrictedPensionCapital).toBeCloseTo(
      200_000 / 1.025,
    );
    // After access, the pension contributes its value net of the 20% withdrawal tax.
    expect(standard?.outcomes[0]?.accessibleCapital).toBe(660_000);
    expect(standard?.timeline[120]?.accessibleCapital).toBeCloseTo(
      660_000 / 1.025 ** 10,
    );
    expect(standard?.timeline[120]?.restrictedPensionCapital).toBe(0);
    for (const { timeline } of result.pathComparisons) {
      expect(timeline).toHaveLength(421);
      expect(timeline[12]).toEqual(standard?.timeline[12]);
      expect(timeline.at(-1)?.date).toBe("2062-01-01");
    }
  });

  it("funds the dated mortgage once and saves only the pay left after the instalment", () => {
    const input = facts();
    input.openingSnapshot = true;
    input.plannedRetirementDate = input.startDate;
    input.annualSpending = 0;
    input.delayedIncomeAnnual = 0;
    input.annualNetEmploymentIncome = 12000;
    input.accounts = [
      account({ id: "isa", name: "ISA", balance: 5000 }),
      account({
        id: "loan",
        name: "Loan",
        assetType: "mortgage",
        balance: -500,
        taxWrapper: undefined,
      }),
    ];
    input.withdrawalOrder = ["isa"];
    input.mortgagePayments = [
      {
        date: "2027-02-01",
        accountId: "loan",
        principal: 500,
        interest: 50,
        fees: 10,
      },
    ];
    const result = compareRetirementProjectionRanges({
      facts: input,
      assumptionSets: [
        {
          ...assumptions[1],
          annualReturn: 0,
          annualFeeRate: 0,
          annualInflation: 0,
        },
      ],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    expect(
      result.pathComparisons.map(({ outcomes }) => outcomes[0]),
    ).toMatchObject([
      { liabilities: 0, liquidWithdrawalCapital: 4440 },
      { liabilities: 0, liquidWithdrawalCapital: 124440 },
      { liabilities: 0, liquidWithdrawalCapital: 64440 },
    ]);
  });

  it("keeps pay rises on the projection anniversary when hours change mid-year", () => {
    const result = compareRetirementProjectionRanges({
      facts: {
        ...facts(),
        openingSnapshot: true,
        plannedRetirementDate: "2028-07-01",
        annualNetEmploymentIncome: 12_000,
        annualSpending: 0,
        delayedIncomeAnnual: 0,
        accounts: [account({ id: "isa", name: "ISA", balance: 0 })],
        withdrawalOrder: ["isa"],
      },
      assumptionSets: [
        {
          ...assumptions[1],
          annualReturn: 0,
          annualFeeRate: 0,
          annualInflation: 0.1,
        },
      ],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    // The first raise is in January 2028. Six full payments follow before July.
    const beforeChange = 11 * 1000 + 6 * 1100;
    const monthly = (year: number) => Math.round(100_000 * 1.1 ** year) / 100;
    const later = Array.from(
      { length: 8 },
      (_, i) => monthly(i + 2) * 12,
    ).reduce((sum, year) => sum + year, 6 * 1100 + monthly(10));
    const [stop, stay, reduce] = result.pathComparisons.map(
      ({ outcomes }) => outcomes[0]?.totalNetWorth,
    );
    expect(stop).toBe(beforeChange);
    expect(stay).toBeCloseTo(beforeChange + later);
    expect(reduce).toBeCloseTo(beforeChange + later / 2, 0);
  });

  it("keeps full pay when the work change is beyond the comparison horizon", () => {
    const result = compareRetirementProjectionRanges({
      facts: { ...facts(), plannedRetirementDate: "2052-01-01" },
      assumptionSets: [assumptions[1]],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    const [stop, stay, reduce] = result.pathComparisons;
    expect(reduce?.outcomes).toEqual(stay?.outcomes);
    expect(stop?.outcomes).toEqual(stay?.outcomes);
  });

  it("validates every pension allocation before projecting", () => {
    const input = facts();
    const valid = {
      accountId: "pension",
      annualEmployeeGross: 1000,
      annualEmployer: 0,
    };
    const run = () =>
      compareRetirementProjectionRanges({
        facts: input,
        assumptionSets: assumptions,
        pathOptions: { lowerIncomeRate: 0.5 },
      });
    input.contributionPlans = [valid, { ...valid, accountId: "isa" }];
    expect(run).toThrow(/tracked pension/);
    input.contributionPlans = [valid, { ...valid, annualEmployer: -1 }];
    expect(run).toThrow(/Annual employer pension contribution/);
  });

  it("compares every named range at the fixed planning horizons", () => {
    const result = compareRetirementProjectionRanges({
      facts: facts(),
      assumptionSets: assumptions,
      pathOptions: {
        lowerIncomeRate: 0.5,
      },
    });

    expect(result.assumptionComparisons).toHaveLength(3);
    expect(
      result.assumptionComparisons[0]?.outcomes.map(
        ({ horizonYears }) => horizonYears,
      ),
    ).toEqual([10, 15, 20, 30]);
    expect(result.pathComparisons.map(({ path }) => path.id)).toEqual([
      "stop-work",
      "stay-in-work",
      "reduced-work",
    ]);
    expect(
      result.pathComparisons[0]?.outcomes.map(
        ({ horizonYears }) => horizonYears,
      ),
    ).toEqual([10, 15, 20]);
  });

  it("separates adverse return sequence, inflation, spending, delayed income, and tax effects", () => {
    const result = compareRetirementProjectionRanges({
      facts: facts(),
      assumptionSets: assumptions,
      pathOptions: {
        lowerIncomeRate: 0.5,
      },
    });
    const conservative = result.assumptionComparisons[0];

    expect(conservative?.effects.earlyMarketSequence).toBeLessThan(0);
    expect(conservative?.effects.inflation).toBeLessThan(0);
    expect(conservative?.effects.spendingChange).toBeLessThan(0);
    expect(conservative?.effects.delayedIncome).toBeLessThanOrEqual(0);
    expect(conservative?.effects.withdrawalTax).toBeLessThanOrEqual(0);
  });

  it("compares stopping, staying, and reducing work against the same starting facts", () => {
    const result = compareRetirementProjectionRanges({
      facts: facts(),
      assumptionSets: assumptions,
      pathOptions: {
        lowerIncomeRate: 0.5,
      },
    });
    const byPath = new Map(
      result.pathComparisons.map((comparison) => [
        comparison.path.id,
        comparison,
      ]),
    );

    expect(byPath.get("stop-work")?.path.retirementDate).toBe("2035-01-01");
    expect(byPath.get("stay-in-work")?.path.retirementDate).toBeNull();
    expect(byPath.get("reduced-work")?.path.annualNetEmploymentIncome).toBe(
      21_000,
    );
    expect(
      byPath.get("stay-in-work")?.outcomes.at(-1)?.totalNetWorth,
    ).toBeGreaterThan(
      byPath.get("stop-work")?.outcomes.at(-1)?.totalNetWorth ?? 0,
    );
    expect(
      byPath.get("reduced-work")?.outcomes.at(-1)?.totalNetWorth,
    ).toBeLessThan(
      byPath.get("stay-in-work")?.outcomes.at(-1)?.totalNetWorth ?? 0,
    );
  });

  it("uses reduced earnings for linked-fund tax after the work change", () => {
    const input = facts();
    input.plannedRetirementDate = "2028-01-01";
    input.annualSpending = 0;
    input.delayedIncomeAnnual = 0;
    input.accounts.push(
      account({
        id: "fund",
        name: "Taxable fund",
        balance: 100_000,
        ownerId: "member",
        taxWrapper: "taxable",
        fundTax: {
          jurisdiction: "england-and-northern-ireland",
          taxYear: "2026-27",
          rules: "reviewed",
          incomePence: 6_000_000,
          retirementIncomePence: 0,
          pooledCostPence: 8_000_000,
          incomeYield: 0.05,
          interestPence: 0,
          otherGainsPence: 0,
          otherDividendsPence: 0,
        },
      }),
    );
    input.withdrawalOrder.unshift("fund");

    const result = compareRetirementProjectionRanges({
      facts: input,
      assumptionSets: [{ ...assumptions[1], annualReturn: 0 }],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    const taxes = new Map(
      result.pathComparisons.map(({ path, outcomes }) => [
        path.id,
        outcomes[0]?.cumulativeTax ?? 0,
      ]),
    );

    expect(taxes.get("reduced-work")).toBeLessThan(
      taxes.get("stay-in-work") ?? 0,
    );
    expect(taxes.get("reduced-work")).toBeGreaterThan(
      taxes.get("stop-work") ?? 0,
    );
  });

  it("keeps home value, liabilities, restricted pension, and unfunded spending separate", () => {
    const input = facts();
    input.accounts.push(
      account({
        id: "home",
        name: "Home",
        balance: 300_000,
        assetType: "property",
        liquidity: "illiquid",
      }),
      account({
        id: "mortgage",
        name: "Mortgage",
        balance: -100_000,
        assetType: "mortgage",
        liquidity: "illiquid",
        taxWrapper: undefined,
      }),
    );
    const pension = input.accounts.find(({ id }) => id === "pension");
    if (pension?.accessPolicy != null) {
      pension.accessPolicy = {
        ...pension.accessPolicy,
        accessibleFromDate: "2040-01-01",
      };
    }
    input.contributionPlans = [
      {
        accountId: "pension",
        annualEmployeeGross: 6_000,
        annualEmployer: 3_000,
      },
    ];

    const result = compareRetirementProjectionRanges({
      facts: input,
      assumptionSets: assumptions,
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    const outcome = result.assumptionComparisons.find(
      ({ assumption }) => assumption.id === "central",
    )?.outcomes[0];

    expect(outcome).toMatchObject({
      liabilities: expect.any(Number),
      restrictedPensionCapital: expect.any(Number),
    });
    expect(outcome?.retainedHomeEquity).toBeGreaterThan(300_000);
    expect(outcome?.liabilities).toBeGreaterThan(100_000);
    expect(outcome?.restrictedPensionCapital).toBeGreaterThan(200_000);
    expect(outcome?.liquidWithdrawalCapital).toBeLessThan(
      outcome?.totalNetWorth ?? 0,
    );
  });

  it("blocks unsupported withdrawal rules before returning results", () => {
    const input = facts();
    const isa = input.accounts.find(({ id }) => id === "isa");
    if (isa != null) {
      isa.accessPolicy = {
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
        taxTreatment: {
          kind: "unsupported",
          reason: "Provider exit charge needs manual review",
        },
        canFundOrdinarySpending: true,
      };
    }

    expect(() =>
      compareRetirementProjectionRanges({
        facts: input,
        assumptionSets: assumptions,
        pathOptions: { lowerIncomeRate: 0.5 },
      }),
    ).toThrow(
      "Cannot show retirement forecast: ISA: Provider exit charge needs manual review",
    );
  });

  it("moves released home equity into withdrawal capital only on the chosen date", () => {
    const input = facts();
    input.accounts.push(
      account({
        id: "home",
        name: "Home",
        balance: 300_000,
        assetType: "property",
        liquidity: "illiquid",
        expectedAnnualReturn: 0,
      }),
      account({
        id: "mortgage",
        name: "Mortgage",
        balance: -100_000,
        assetType: "mortgage",
        liquidity: "illiquid",
        taxWrapper: undefined,
        expectedAnnualReturn: 0,
      }),
    );
    input.housingReleases = [
      {
        id: "downsize",
        date: "2035-01-01",
        sourcePropertyAccountId: "home",
        destinationAccountId: "isa",
        grossProceeds: 300_000,
        retainedHousingValue: 0,
        tax: 0,
        fees: 10_000,
        liabilitySettlements: [{ accountId: "mortgage", amount: 100_000 }],
      },
    ];

    const result = compareRetirementProjectionRanges({
      facts: input,
      assumptionSets: assumptions,
      pathOptions: { lowerIncomeRate: 0.5 },
    });
    const outcome = result.assumptionComparisons.find(
      ({ assumption }) => assumption.id === "central",
    )?.outcomes[0];

    expect(outcome).toMatchObject({
      retainedHomeEquity: 0,
      liabilities: 0,
    });
    expect(outcome?.liquidWithdrawalCapital).toBeGreaterThan(0);
  });

  it("keeps the central path alive when the conservative sequence exhausts accessible capital", () => {
    const result = compareRetirementProjectionRanges({
      facts: facts(),
      assumptionSets: assumptions,
      pathOptions: {
        lowerIncomeRate: 0.5,
      },
    });
    const [conservative, central] = result.assumptionComparisons;

    expect(
      conservative?.outcomes.at(-1)?.accessibleCapitalExhaustionDate,
    ).not.toBeNull();
    expect(conservative?.outcomes.at(-1)?.cashRunwayMonths).not.toBeNull();
    expect(conservative?.outcomes.at(-1)?.portfolioSurvives).toBe(false);
    expect(
      central?.outcomes.at(-1)?.accessibleCapitalExhaustionDate,
    ).toBeNull();
    expect(central?.outcomes.at(-1)?.portfolioSurvives).toBe(true);
  });
});
