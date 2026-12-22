import { describe, expect, it } from "vitest";
import {
  AccountAccessPolicySchema,
  compareRetirementCapitalScenarios,
  projectRetirementCapital,
  type RetirementCapitalAccount,
  type RetirementCapitalScenario,
} from "@/app/_projects/personal-finance-app/domain";

function account(
  overrides: Partial<RetirementCapitalAccount> &
    Pick<RetirementCapitalAccount, "id" | "name" | "balance">,
): RetirementCapitalAccount {
  return {
    provider: "Test provider",
    assetType: "stocks",
    liquidity: "liquid",
    taxWrapper: "isa",
    expectedAnnualReturn: 0,
    ...overrides,
  };
}

function scenario(
  accounts: RetirementCapitalAccount[],
  overrides: Partial<RetirementCapitalScenario> = {},
): RetirementCapitalScenario {
  return {
    id: "base",
    label: "Base order",
    startDate: "2035-01-01",
    endDate: "2035-03-01",
    annualSpending: 12_000,
    accounts,
    withdrawalOrder: accounts.map(({ id }) => id),
    ...overrides,
  };
}

describe("projectRetirementCapital", () => {
  it("keeps one-off spending separate from later receipts and the opening snapshot", () => {
    const cash = account({ id: "cash", name: "Cash", balance: 100 });
    const flow = { accountId: cash.id, label: "Trip" };
    const result = projectRetirementCapital(
      scenario([cash], {
        openingSnapshot: true,
        annualSpending: 0,
        plannedFlows: [
          { ...flow, date: "2035-01-01", amount: -100 },
          { ...flow, date: "2035-01-20", amount: 75 },
          { ...flow, date: "2035-01-10", amount: -150 },
          { ...flow, date: "2035-03-01", amount: -100 },
          { ...flow, date: "2035-03-01", amount: 25 },
          { ...flow, date: "2035-03-02", amount: 200 },
        ],
      }),
    );
    expect(result.points).toMatchObject([
      { openingSnapshot: true, accessibleCapital: 100, spendingRequired: 0 },
      { accessibleCapital: 75, spendingRequired: 150, spendingShortfall: 50 },
      { accessibleCapital: 0, spendingRequired: 100, spendingShortfall: 0 },
    ]);
    expect(result.accessibleCapitalExhaustionDate).toBe("2035-02-01");
  });

  it("rejects invalid planned entries and receipts that cannot reach an account", () => {
    const build = (date: string, amount: number) =>
      projectRetirementCapital(
        scenario([account({ id: "cash", name: "Cash", balance: 0 })], {
          endDate: "2035-03-15",
          plannedFlows: [
            { date, amount, label: "Grant", accountId: "missing" },
          ],
        }),
      );
    expect(() => build("2035-02-29", 1)).toThrow(/valid date/);
    expect(() => build("2035-02-01", Number.NaN)).toThrow(
      /valid date and amount/,
    );
    expect(() => build("2035-02-01", 1)).toThrow(/opening balance.*Grant/);
    expect(() => build("2035-03-15", 1)).toThrow(/opening balance.*Grant/);
    expect(() => build("2035-03-16", 1)).not.toThrow();
  });

  it("uses the withdrawal order for a bill even when it names another account", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({ id: "isa", name: "ISA", balance: 100 }),
          account({ id: "bank", name: "Bank", balance: 200 }),
        ],
        {
          openingSnapshot: true,
          annualSpending: 0,
          withdrawalOrder: ["bank", "isa"],
          plannedFlows: [
            {
              date: "2035-01-15",
              amount: -225,
              label: "Repair",
              accountId: "isa",
            },
          ],
        },
      ),
    );
    expect(result.points[1]?.withdrawals).toMatchObject([
      { accountId: "bank", grossWithdrawal: 200 },
      { accountId: "isa", grossWithdrawal: 25 },
    ]);
  });

  it("does not use a delayed pension to cover an earlier bill in the same month", () => {
    const result = projectRetirementCapital(
      scenario([account({ id: "bank", name: "Bank", balance: 30 })], {
        openingSnapshot: true,
        annualSpending: 1200,
        plannedFlows: [
          {
            date: "2035-01-10",
            amount: -80,
            label: "Repair",
            accountId: "bank",
          },
        ],
        incomeStreams: [
          {
            id: "db",
            name: "Pension",
            kind: "defined-benefit-pension",
            ownerId: "primary",
            amount: 200,
            amountBasis: "net",
            frequency: "monthly",
            currency: "GBP",
            startDate: "2035-01-20",
            inflation: { kind: "level" },
            provenance: { kind: "manual-estimate" },
            taxTreatment: { kind: "already-net" },
            interactingBenefits: [],
          },
        ],
      }),
    );
    expect(result.points[1]).toMatchObject({
      spendingRequired: 180,
      portfolioSpendingRequired: 80,
      netSpendingCash: 30,
      spendingShortfall: 50,
      accessibleCapital: 100,
      retirementIncome: { netAmount: 200 },
    });
    expect(result.accessibleCapitalExhaustionDate).toBe("2035-02-01");
  });

  it("keeps the valuation untouched and starts monthly activity one month later", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({
            id: "isa",
            name: "ISA",
            balance: 10000,
            expectedAnnualReturn: 1.01 ** 12 - 1,
          }),
        ],
        {
          openingSnapshot: true,
          startDate: "2028-01-31",
          endDate: "2028-03-31",
          annualSpendingGrowthRate: 1.01 ** 12 - 1,
          contributions: [
            {
              id: "work",
              label: "Work",
              accountId: "isa",
              kind: "employer",
              annualAmount: 1200,
              startDate: "2028-01-31",
              endDate: "2028-02-29",
            },
          ],
          incomeStreams: [
            {
              id: "db",
              name: "Pension",
              kind: "defined-benefit-pension",
              ownerId: "primary",
              amount: 200,
              amountBasis: "net",
              frequency: "monthly",
              currency: "GBP",
              startDate: "2028-01-31",
              inflation: { kind: "level" },
              provenance: { kind: "manual-estimate" },
              taxTreatment: { kind: "already-net" },
              interactingBenefits: [],
            },
          ],
        },
      ),
    );
    expect(result.points).toMatchObject([
      {
        date: "2028-01-31",
        openingSnapshot: true,
        totalNetWorth: 10000,
        spendingRequired: 0,
        retirementIncome: { netAmount: 0, streams: [] },
        contributions: [],
        withdrawals: [],
        spendingShortfall: 0,
      },
      {
        date: "2028-02-29",
        spendingRequired: 1000,
        grossWithdrawal: 800,
        totalNetWorth: 9400,
        retirementIncome: { netAmount: 200 },
        contributions: [{ amount: 100 }],
      },
      {
        date: "2028-03-31",
        spendingRequired: 1010,
        grossWithdrawal: 810,
        totalNetWorth: 8684,
        contributions: [],
      },
    ]);
  });

  it("keeps a valuation-only horizon free of cash flows", () => {
    const result = projectRetirementCapital(
      scenario([], {
        openingSnapshot: true,
        startDate: "2035-01-31",
        endDate: "2035-02-27",
      }),
    );
    expect(result.points).toHaveLength(1);
    expect(result.accessibleCapitalExhaustionDate).toBeNull();
  });

  it("still requires withdrawal tax assumptions for unclassified investments", () => {
    const result = projectRetirementCapital(
      scenario([
        account({
          id: "other",
          name: "Other",
          balance: 2500,
          taxWrapper: undefined,
        }),
      ]),
    );
    expect(result.withdrawalOrder[0]?.taxWrapper).toBe("taxable");
    expect(result.openingAccessibleCapital).toBe(0);
  });

  it("rejects access policies whose tax and fee consume the withdrawal", () => {
    expect(() =>
      AccountAccessPolicySchema.parse({
        withdrawalFeeRate: 0.25,
        taxTreatment: { kind: "fixed-rate", rate: 0.75 },
      }),
    ).toThrow("Withdrawal tax and fee rates must total less than 100%");
  });

  it("reports accessible-capital exhaustion while restricted net worth remains positive", () => {
    const result = projectRetirementCapital(
      scenario([
        account({ id: "isa", name: "ISA", balance: 1_500 }),
        account({
          id: "pension",
          name: "Pension",
          balance: 100_000,
          taxWrapper: "pension",
          liquidity: "illiquid",
          accessPolicy: {
            accessibleFromDate: "2040-01-01",
            accessDelayMonths: 0,
            withdrawalFeeRate: 0,
            taxTreatment: { kind: "fixed-rate", rate: 0.2 },
            canFundOrdinarySpending: true,
          },
        }),
      ]),
    );

    expect(result.openingNetWorth).toBe(101_500);
    expect(result.openingAccessibleCapital).toBe(1_500);
    expect(result.openingRestrictedCapital).toBe(100_000);
    expect(result.accessibleCapitalExhaustionDate).toBe("2035-02-01");
    expect(result.points[1]).toMatchObject({
      spendingShortfall: 500,
      totalNetWorth: 100_000,
    });
  });

  it("merges partial policies with wrapper and liquidity defaults", () => {
    const partialPolicy = AccountAccessPolicySchema.parse({
      accessDelayMonths: 1,
    });
    const result = projectRetirementCapital(
      scenario([
        account({
          id: "isa",
          name: "ISA",
          balance: 2_000,
          accessPolicy: partialPolicy,
        }),
        account({
          id: "property",
          name: "Property",
          balance: 100_000,
          assetType: "property",
          liquidity: "illiquid",
          accessPolicy: AccountAccessPolicySchema.parse({}),
        }),
      ]),
    );

    expect(result.points[0]?.restrictions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: "isa",
          reason: "not-yet-accessible",
        }),
        expect.objectContaining({
          accountId: "property",
          reason: "ordinary-spending-disabled",
        }),
      ]),
    );
    expect(result.points[1]?.withdrawals).toEqual([
      expect.objectContaining({
        accountId: "isa",
        tax: 0,
        netSpendingCash: 1_000,
      }),
    ]);
  });

  it("honours an explicit property withdrawal policy for direct forecasts", () => {
    const home = account({
      id: "home",
      name: "Home",
      assetType: "property",
      taxWrapper: undefined,
      balance: 1000,
      accessPolicy: {
        canFundOrdinarySpending: true,
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
        taxTreatment: { kind: "tax-free" },
      },
    });
    expect(projectRetirementCapital(scenario([home])).points[0]).toMatchObject({
      spendingShortfall: 0,
      retainedHomeEquity: 0,
      withdrawals: [{ accountId: home.id, grossWithdrawal: 1000 }],
    });
  });

  it("starts pension withdrawals on the configured access date", () => {
    const result = projectRetirementCapital(
      scenario([
        account({ id: "cash", name: "Cash", balance: 2_000 }),
        account({
          id: "pension",
          name: "Pension",
          balance: 10_000,
          taxWrapper: "pension",
          accessPolicy: {
            accessibleFromDate: "2035-03-01",
            accessDelayMonths: 0,
            withdrawalFeeRate: 0,
            taxTreatment: { kind: "fixed-rate", rate: 0.2 },
            canFundOrdinarySpending: true,
          },
        }),
      ]),
    );

    expect(result.points[0]?.withdrawals[0]?.accountId).toBe("cash");
    expect(result.points[1]?.withdrawals[0]?.accountId).toBe("cash");
    expect(result.points[2]?.withdrawals).toEqual([
      {
        accountId: "pension",
        accountName: "Pension",
        taxWrapper: "pension",
        grossWithdrawal: 1_250,
        tax: 250,
        fee: 0,
        netSpendingCash: 1_000,
      },
    ]);
  });

  it("uses dated retirement income before portfolio withdrawals", () => {
    const result = projectRetirementCapital(
      scenario([account({ id: "isa", name: "ISA", balance: 10_000 })], {
        endDate: "2035-02-01",
        incomeStreams: [
          {
            id: "db-pension",
            name: "Defined-benefit pension",
            kind: "defined-benefit-pension",
            ownerId: "primary",
            amount: 750,
            amountBasis: "net",
            frequency: "monthly",
            currency: "GBP",
            startDate: "2035-02-01",
            inflation: { kind: "level" },
            survivorTreatment: {
              kind: "percentage",
              survivorOwnerId: "partner",
              percentage: 0.5,
            },
            provenance: { kind: "manual-estimate" },
            taxTreatment: { kind: "already-net" },
            interactingBenefits: [],
          },
        ],
      }),
    );

    expect(result.points[0]).toMatchObject({
      spendingRequired: 1_000,
      portfolioSpendingRequired: 1_000,
      netSpendingCash: 1_000,
    });
    expect(result.points[1]).toMatchObject({
      spendingRequired: 1_000,
      retirementIncome: { netAmount: 750 },
      portfolioSpendingRequired: 250,
      grossWithdrawal: 250,
      netSpendingCash: 250,
    });
  });

  it("keeps surplus income outside the portfolio when only a Lifetime ISA is accessible", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({
            id: "lisa",
            name: "Lifetime ISA",
            taxWrapper: "lifetime-isa",
            lifetimeIsaAccessDate: "2035-01-01",
            balance: 100,
          }),
        ],
        {
          openingSnapshot: true,
          annualSpending: 1200,
          plannedFlows: [
            {
              label: "Bill",
              accountId: "lisa",
              date: "2035-01-15",
              amount: -50,
            },
          ],
          incomeStreams: [
            {
              id: "pay",
              name: "Pay",
              ownerId: "primary",
              kind: "other",
              amount: 200,
              amountBasis: "net",
              frequency: "monthly",
              currency: "GBP",
              startDate: "2035-02-01",
              inflation: { kind: "level" },
              provenance: { kind: "manual-estimate" },
              taxTreatment: { kind: "already-net" },
              interactingBenefits: [],
            },
          ],
        },
      ),
    );
    expect(result.points[1]).toMatchObject({
      accessibleCapital: 50,
      portfolioSpendingRequired: 50,
      spendingShortfall: 0,
    });
    expect(result.endingNetWorth).toBe(50);
  });

  it("grows nominal spending from the configured annual rate", () => {
    const result = projectRetirementCapital(
      scenario([account({ id: "isa", name: "ISA", balance: 100_000 })], {
        endDate: "2036-01-01",
        annualSpendingGrowthRate: 0.1,
      }),
    );

    expect(result.points[0]?.spendingRequired).toBe(1_000);
    expect(result.points.at(-1)?.spendingRequired).toBe(1_100);
  });

  it("uses the explicit taxable-to-ISA-to-pension order and itemises deductions", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({
            id: "taxable",
            name: "General account",
            balance: 600,
            taxWrapper: "taxable",
            accessPolicy: {
              accessDelayMonths: 0,
              withdrawalFeeRate: 0.02,
              taxTreatment: { kind: "fixed-rate", rate: 0.18 },
              canFundOrdinarySpending: true,
            },
          }),
          account({ id: "isa", name: "ISA", balance: 600 }),
          account({
            id: "pension",
            name: "Pension",
            balance: 600,
            taxWrapper: "pension",
            accessPolicy: {
              accessibleFromDate: "2035-01-01",
              accessDelayMonths: 0,
              withdrawalFeeRate: 0,
              taxTreatment: { kind: "fixed-rate", rate: 0.2 },
              canFundOrdinarySpending: true,
            },
          }),
        ],
        { endDate: "2035-01-01" },
      ),
    );

    expect(result.withdrawalOrder.map(({ taxWrapper }) => taxWrapper)).toEqual([
      "taxable",
      "isa",
      "pension",
    ]);
    expect(result.points[0]?.withdrawals).toEqual([
      {
        accountId: "taxable",
        accountName: "General account",
        taxWrapper: "taxable",
        grossWithdrawal: 600,
        tax: 108,
        fee: 12,
        netSpendingCash: 480,
      },
      {
        accountId: "isa",
        accountName: "ISA",
        taxWrapper: "isa",
        grossWithdrawal: 520,
        tax: 0,
        fee: 0,
        netSpendingCash: 520,
      },
    ]);
  });

  it("keeps retained property outside accessible capital", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({ id: "isa", name: "ISA", balance: 2_000 }),
          account({
            id: "home",
            name: "Home",
            balance: 300_000,
            assetType: "property",
            liquidity: "illiquid",
          }),
        ],
        { endDate: "2035-01-01", withdrawalOrder: ["isa"] },
      ),
    );

    expect(result.openingAccessibleCapital).toBe(2_000);
    expect(result.openingRestrictedCapital).toBe(300_000);
    expect(result.openingRetainedHomeEquity).toBe(300_000);
    expect(result.openingLiabilities).toBe(0);
    expect(result.openingNetWorth).toBe(302_000);
  });

  it("releases housing equity only in the selected scenario and settles liabilities", () => {
    const accounts = [
      account({ id: "cash", name: "Cash", balance: 0 }),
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
    ];
    const [retain, sell] = compareRetirementCapitalScenarios([
      scenario(accounts, {
        id: "retain",
        label: "Retain home",
        endDate: "2035-01-01",
        withdrawalOrder: ["cash"],
      }),
      scenario(accounts, {
        id: "sell",
        label: "Sell and rent",
        endDate: "2035-01-01",
        withdrawalOrder: ["cash"],
        housingReleases: [
          {
            id: "sell-home",
            date: "2035-01-01",
            sourcePropertyAccountId: "home",
            destinationAccountId: "cash",
            grossProceeds: 310_000,
            retainedHousingValue: 0,
            tax: 0,
            fees: 10_000,
            liabilitySettlements: [{ accountId: "mortgage", amount: 110_000 }],
          },
        ],
      }),
    ]);

    expect(retain?.accessibleCapitalExhaustionDate).toBe("2035-01-01");
    expect(retain?.points[0]).toMatchObject({
      spendingShortfall: 1_000,
      retainedHomeEquity: 300_000,
      liabilities: 100_000,
      totalNetWorth: 200_000,
    });
    expect(sell?.points[0]).toMatchObject({
      spendingShortfall: 0,
      accessibleCapital: 199_000,
      retainedHomeEquity: 0,
      liabilities: 0,
      restrictedCapital: 0,
      totalNetWorth: 199_000,
      housingReleases: [
        {
          liabilitySettlements: [{ accountId: "mortgage", amount: 100_000 }],
          netReleasedCapital: 200_000,
        },
      ],
    });
  });

  it("applies dated gross employee and employer contributions to restricted pension capital", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({
            id: "pension",
            name: "Pension",
            balance: 10_000,
            taxWrapper: "pension",
            liquidity: "illiquid",
            accessPolicy: {
              accessibleFromDate: "2040-01-01",
              accessDelayMonths: 0,
              withdrawalFeeRate: 0,
              taxTreatment: { kind: "fixed-rate", rate: 0.2 },
              canFundOrdinarySpending: true,
            },
          }),
        ],
        {
          annualSpending: 0,
          endDate: "2035-02-01",
          contributions: [
            {
              id: "employee",
              label: "Gross employee contribution",
              accountId: "pension",
              kind: "employee-gross",
              annualAmount: 1_200,
              startDate: "2035-01-01",
              endDate: "2035-02-01",
            },
            {
              id: "employer",
              label: "Employer contribution",
              accountId: "pension",
              kind: "employer",
              annualAmount: 600,
              startDate: "2035-01-01",
              endDate: "2035-02-01",
            },
          ],
        },
      ),
    );

    expect(result.points[0]?.contributions).toEqual([
      expect.objectContaining({ id: "employee", amount: 100 }),
      expect.objectContaining({ id: "employer", amount: 50 }),
    ]);
    expect(result.points[1]?.restrictedPensionCapital).toBe(10_300);
    expect(result.points[1]?.liquidWithdrawalCapital).toBe(0);
  });

  it.each([
    [false, "2035-01-15"],
    [true, "2035-01-01"],
  ] as const)(
    "applies housing proceeds on the first eligible date (opening snapshot %s, sale %s)",
    (openingSnapshot, date) => {
      const plan = scenario(
        [
          account({ id: "cash", name: "Cash", balance: 0 }),
          account({
            id: "home",
            name: "Home",
            balance: 100_000,
            assetType: "property",
            liquidity: "illiquid",
          }),
        ],
        {
          openingSnapshot,
          endDate: "2035-02-01",
          annualSpending: 0,
          withdrawalOrder: ["cash"],
          housingReleases: [
            {
              id: "mid-month-sale",
              date,
              sourcePropertyAccountId: "home",
              destinationAccountId: "cash",
              grossProceeds: 100_000,
              retainedHousingValue: 0,
              tax: 0,
              fees: 0,
              liabilitySettlements: [],
            },
          ],
        },
      );
      const result = projectRetirementCapital(plan);
      expect(() =>
        projectRetirementCapital({ ...plan, endDate: "2035-01-31" }),
      ).toThrow(/payment date within the forecast/);
      expect(() =>
        projectRetirementCapital({
          ...plan,
          housingReleases: plan.housingReleases?.map((release) => ({
            ...release,
            fees: release.grossProceeds + 1,
          })),
        }),
      ).toThrow(/invalid amounts/);

      expect(result.points[0]?.housingReleases).toEqual([]);
      expect(result.points[1]).toMatchObject({
        accessibleCapital: 100_000,
        restrictedCapital: 0,
        housingReleases: [{ id: "mid-month-sale" }],
      });
    },
  );

  it("rejects a housing release after the property has been fully released", () => {
    expect(() =>
      projectRetirementCapital(
        scenario(
          [
            account({ id: "cash", name: "Cash", balance: 0 }),
            account({
              id: "home",
              name: "Home",
              balance: 100_000,
              assetType: "property",
              liquidity: "illiquid",
            }),
          ],
          {
            endDate: "2035-02-01",
            annualSpending: 0,
            withdrawalOrder: ["cash"],
            housingReleases: [
              {
                id: "sell-home",
                date: "2035-01-01",
                sourcePropertyAccountId: "home",
                destinationAccountId: "cash",
                grossProceeds: 100_000,
                retainedHousingValue: 0,
                tax: 0,
                fees: 0,
                liabilitySettlements: [],
              },
              {
                id: "sell-home-again",
                date: "2035-02-01",
                sourcePropertyAccountId: "home",
                destinationAccountId: "cash",
                grossProceeds: 100_000,
                retainedHousingValue: 0,
                tax: 0,
                fees: 0,
                liabilitySettlements: [],
              },
            ],
          },
        ),
      ),
    ).toThrow(
      'Housing release "sell-home-again" cannot be applied after the property has been fully released',
    );
  });

  it("keeps unsupported tax treatment visible and applies access delays", () => {
    const result = projectRetirementCapital(
      scenario(
        [
          account({
            id: "unsupported",
            name: "Legacy plan",
            balance: 10_000,
            taxWrapper: "pension",
            accessPolicy: {
              accessibleFromDate: "2035-01-01",
              accessDelayMonths: 0,
              withdrawalFeeRate: 0,
              taxTreatment: {
                kind: "unsupported",
                reason: "Provider-specific exit tax is not modelled",
              },
              canFundOrdinarySpending: true,
            },
          }),
          account({
            id: "delayed",
            name: "Notice account",
            balance: 10_000,
            accessPolicy: {
              accessDelayMonths: 2,
              withdrawalFeeRate: 0,
              taxTreatment: { kind: "tax-free" },
              canFundOrdinarySpending: true,
            },
          }),
        ],
        { annualSpending: 6_000 },
      ),
    );

    expect(result.points[0]?.restrictions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: "unsupported",
          reason: "unsupported-tax-treatment",
        }),
        expect.objectContaining({
          accountId: "delayed",
          reason: "not-yet-accessible",
        }),
      ]),
    );
    expect(result.points[2]?.withdrawals).toEqual([
      expect.objectContaining({
        accountId: "delayed",
        netSpendingCash: 500,
      }),
    ]);
  });
});

describe("scheduled mortgages", () => {
  const loan = account({
    id: "loan",
    assetType: "mortgage",
    name: "Home loan",
    balance: -1000,
    expectedAnnualReturn: 0.1,
  });
  const instalment = {
    accountId: loan.id,
    principal: 500,
    interest: 50,
    fees: 10,
  };
  const cash = account({
    id: "cash",
    name: "Cash",
    assetType: "cash",
    balance: 5000,
  });
  it("uses the remaining loan when the original balance exceeds sale proceeds", () => {
    const home = account({
      id: "home",
      name: "Home",
      assetType: "property",
      balance: 800,
    });
    const sale = {
      id: "sale",
      date: "2035-02-15",
      sourcePropertyAccountId: home.id,
      destinationAccountId: cash.id,
      grossProceeds: 800,
      retainedHousingValue: 0,
      tax: 0,
      fees: 0,
      liabilitySettlements: [{ accountId: loan.id, amount: 1000 }],
    };
    const plan = scenario([cash, loan, home], {
      annualSpending: 0,
      withdrawalOrder: [cash.id],
      housingReleases: [sale],
      mortgagePayments: [{ ...instalment, date: "2035-02-01" }],
    });
    expect(projectRetirementCapital(plan).points[2]).toMatchObject({
      accessibleCapital: 4740,
      liabilities: 0,
      housingReleases: [{ netReleasedCapital: 300 }],
    });
    expect(() =>
      projectRetirementCapital({ ...plan, mortgagePayments: [] }),
    ).toThrow(/invalid amounts/);
    expect(() =>
      projectRetirementCapital({
        ...plan,
        housingReleases: [{ ...sale, fees: -1 }],
      }),
    ).toThrow(/invalid amounts/);
  });

  it("applies unscheduled interest changes in date order alongside a scheduled mortgage", () => {
    const other = {
      ...loan,
      id: "other",
      expectedReturnChanges: [
        { date: "2035-03-01", rate: 0 },
        { date: "2035-02-01", rate: 1.01 ** 12 - 1 },
      ],
    };
    const result = projectRetirementCapital(
      scenario([cash, loan, other], {
        annualSpending: 0,
        withdrawalOrder: [cash.id],
        mortgagePayments: [{ ...instalment, date: "2035-02-01" }],
      }),
    );
    expect(result.points.map((point) => point.liabilities)).toEqual([
      2000, 1510, 1510,
    ]);
  });

  it("keeps earlier interest unchanged when a longer forecast reaches the first instalment", () => {
    const plan = scenario(
      [
        cash,
        {
          ...loan,
          expectedReturnChanges: [
            { date: "2035-02-01", rate: 1.01 ** 12 - 1 },
            { date: "2035-04-01", rate: 0.2 },
          ],
        },
      ],
      {
        annualSpending: 0,
        endDate: "2035-02-01",
        mortgagePayments: [{ ...instalment, date: "2035-02-15" }],
      },
    );
    const short = projectRetirementCapital(plan);
    const long = projectRetirementCapital({ ...plan, endDate: "2035-04-01" });
    expect(long.points.slice(0, 2)).toEqual(short.points);
    expect(long.points.map((point) => point.liabilities)).toEqual([
      1000, 1010, 510, 510,
    ]);
  });

  it("settles the full principal when negative interest reduces the cash due", () => {
    const result = projectRetirementCapital(
      scenario([cash, { ...loan, balance: -1200 }], {
        annualSpending: 0,
        withdrawalOrder: [cash.id],
        mortgagePayments: [
          {
            ...instalment,
            date: "2035-02-01",
            principal: 1200,
            interest: -1.2,
            fees: 0,
          },
        ],
      }),
    );
    expect(result.points[1]).toMatchObject({
      liabilities: 0,
      spendingRequired: 1198.8,
      accessibleCapital: 3801.2,
    });
  });

  it("requires valid instalments for an identifiable mortgage", () => {
    const build = (
      payment: Partial<typeof instalment & { date: string }>,
      extra: RetirementCapitalAccount[] = [],
    ) =>
      projectRetirementCapital(
        scenario([cash, loan, ...extra], {
          mortgagePayments: [{ ...instalment, date: "2035-02-01", ...payment }],
        }),
      );
    expect(() => build({ accountId: cash.id })).toThrow(/matching mortgage/);
    expect(() =>
      build({ accountId: undefined }, [{ ...loan, id: "other" }]),
    ).toThrow(/matching mortgage/);
    expect(() => build({ date: "2035-02-29" })).toThrow(/valid date/);
    expect(() => build({ interest: -501 })).toThrow(/invalid amounts/);
    expect(() => build({ interest: Number.NaN })).toThrow(/invalid amounts/);
    expect(() => build({ fees: -1 })).toThrow(/invalid amounts/);
    expect(() => build({ principal: Number.NaN })).toThrow(/invalid amounts/);
    expect(build({ accountId: undefined }).points[1]?.liabilities).toBe(500);
  });

  it("ignores out-of-range dates without switching off unscheduled interest", () => {
    const result = projectRetirementCapital(
      scenario([cash, loan], {
        startDate: "2035-01-20",
        endDate: "2035-03-15",
        annualSpending: 0,
        mortgagePayments: ["2035-01-19", "2035-03-01", "2035-03-16"].map(
          (date) => ({ ...instalment, date }),
        ),
      }),
    );
    expect(result.points).toHaveLength(2);
    expect(result.points[1]).toMatchObject({
      accessibleCapital: 5000,
      spendingRequired: 0,
      liabilities: 1007.97,
    });
  });

  it.each([
    { available: 5000, remaining: 500, gap: 0, net: 3940 },
    { available: 160, remaining: 900, gap: 400, net: -900 },
    { available: 0, remaining: 1000, gap: 560, net: -1000 },
  ])(
    "only repays funded principal with $available available",
    ({ available, remaining, gap, net }) => {
      const result = projectRetirementCapital(
        scenario([{ ...cash, balance: available }, loan], {
          annualSpending: 0,
          withdrawalOrder: [cash.id],
          mortgagePayments: [{ ...instalment, date: "2035-02-01" }],
        }),
      );
      expect(result.points[1]).toMatchObject({
        spendingRequired: 560,
        liabilities: remaining,
        spendingShortfall: gap,
        totalNetWorth: net,
      });
      expect(result.points[2]).toMatchObject({
        spendingRequired: 0,
        liabilities: remaining,
        totalNetWorth: net,
      });
    },
  );
  it.each([
    { date: "2035-02-10", gap: 560, remaining: 1000, balance: 600 },
    { date: "2035-02-28", gap: 0, remaining: 500, balance: 40 },
  ])(
    "credits a month-end contribution in date order with the $date instalment",
    ({ date, gap, remaining, balance }) => {
      const result = projectRetirementCapital(
        scenario([{ ...cash, balance: 0 }, loan], {
          startDate: "2035-01-31",
          endDate: "2035-02-28",
          openingSnapshot: true,
          annualSpending: 0,
          withdrawalOrder: [cash.id],
          mortgagePayments: [{ ...instalment, date }],
          contributions: [
            {
              id: "work",
              label: "Work",
              accountId: cash.id,
              kind: "employer",
              annualAmount: 7200,
              startDate: "2035-02-28",
            },
          ],
        }),
      );
      expect(result.points[1]).toMatchObject({
        spendingRequired: 560,
        spendingShortfall: gap,
        liabilities: remaining,
        accessibleCapital: balance,
        fees: 0,
      });
    },
  );

  it("uses a planned receipt for a same-day instalment before paying other bills", () => {
    const date = "2035-01-10";
    const result = projectRetirementCapital(
      scenario([{ ...cash, balance: 0 }, loan], {
        openingSnapshot: true,
        annualSpending: 0,
        withdrawalOrder: [cash.id],
        mortgagePayments: [{ ...instalment, date }],
        plannedFlows: [
          { date, label: "Repair", accountId: cash.id, amount: -50 },
          { date, label: "Grant", accountId: cash.id, amount: 560 },
        ],
      }),
    );
    expect(result.points[1]).toMatchObject({
      spendingRequired: 610,
      spendingShortfall: 50,
      liabilities: 500,
      accessibleCapital: 0,
    });
  });

  it("checks pension access on each payment date within a single statement", () => {
    const pension = account({
      id: "pension",
      name: "Pension",
      balance: 2000,
      taxWrapper: "pension",
      accessPolicy: {
        accessibleFromDate: "2035-02-20",
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
        taxTreatment: { kind: "fixed-rate", rate: 0.2 },
        canFundOrdinarySpending: true,
      },
    });
    const result = projectRetirementCapital(
      scenario([pension, loan], {
        startDate: "2035-01-31",
        endDate: "2035-02-28",
        openingSnapshot: true,
        annualSpending: 0,
        withdrawalOrder: [pension.id],
        mortgagePayments: [
          { ...instalment, date: "2035-02-10" },
          { ...instalment, date: "2035-02-20" },
        ],
      }),
    );
    expect(result.points[1]).toMatchObject({
      date: "2035-02-28",
      spendingRequired: 1120,
      spendingShortfall: 560,
      grossWithdrawal: 700,
      tax: 140,
      liabilities: 500,
    });
  });
  it("tracks multiple loans separately and stops billing after payoff", () => {
    const result = projectRetirementCapital(
      scenario([cash, loan, { ...loan, id: "other", balance: -100 }], {
        annualSpending: 0,
        withdrawalOrder: [cash.id],
        mortgagePayments: [
          { ...instalment, date: "2035-01-01", accountId: "other" },
          { ...instalment, date: "2035-02-01", accountId: "other" },
          { ...instalment, date: "2035-02-01" },
          { ...instalment, date: "2035-03-01" },
        ],
      }),
    );
    expect(
      result.points.map((p) => [
        p.spendingRequired,
        p.liabilities,
        p.totalNetWorth,
      ]),
    ).toEqual([
      [160, 1000, 3840],
      [560, 500, 3780],
      [560, 0, 3720],
    ]);
  });
  it.each([
    { sale: "2035-01-09", settled: 1000, spending: 0 },
    { sale: "2035-01-10", settled: 1000, spending: 0 },
    { sale: "2035-01-12", settled: 500, spending: 560 },
  ])(
    "settles the outstanding balance on a sale on $sale",
    ({ sale, settled, spending }) => {
      const home = account({
        id: "home",
        assetType: "property",
        name: "Home",
        balance: 3000,
      });
      const result = projectRetirementCapital(
        scenario([cash, loan, home], {
          annualSpending: 0,
          withdrawalOrder: [cash.id],
          mortgagePayments: [
            { ...instalment, date: "2035-01-10" },
            { ...instalment, date: "2035-02-10" },
          ],
          housingReleases: [
            {
              id: "sale",
              date: sale,
              grossProceeds: 3000,
              retainedHousingValue: 0,
              sourcePropertyAccountId: home.id,
              destinationAccountId: cash.id,
              liabilitySettlements: [{ accountId: loan.id, amount: 1000 }],
              tax: 0,
              fees: 0,
            },
          ],
        }),
      );
      expect(result.points[1]).toMatchObject({
        spendingRequired: spending,
        liabilities: 0,
        housingReleases: [{ netReleasedCapital: 3000 - settled }],
      });
      expect(result.points[2]).toMatchObject({
        spendingRequired: 0,
        accessibleCapital: 8000 - settled - spending,
      });
    },
  );
  it("keeps the opening valuation untouched and anchors later payments to month end", () => {
    const result = projectRetirementCapital(
      scenario([cash, loan], {
        startDate: "2028-01-31",
        endDate: "2028-03-31",
        openingSnapshot: true,
        annualSpending: 0,
        withdrawalOrder: [cash.id],
        mortgagePayments: [
          { ...instalment, date: "2028-02-29" },
          { ...instalment, date: "2028-03-31" },
        ],
      }),
    );
    expect(
      result.points.map((point) => [
        point.date,
        point.spendingRequired,
        point.liabilities,
        point.accessibleCapital,
      ]),
    ).toEqual([
      ["2028-01-31", 0, 1000, 5000],
      ["2028-02-29", 560, 500, 4440],
      ["2028-03-31", 560, 0, 3880],
    ]);
  });
});
