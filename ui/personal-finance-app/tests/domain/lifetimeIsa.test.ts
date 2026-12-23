import { assert, expect, it } from "vitest";
import {
  type AccountAccessPolicy,
  AccountAccessPolicySchema,
  AssetTrackerDataSchema,
  buildRepository,
  createAssetTrackerBackup,
  defaultEmergencyFundAccountPolicy,
  equalSharedOwnership,
  getAccountDetail,
  getPortfolioPositionSummary,
  personalOwnership,
  projectRetirementCapital,
} from "../../domain";

function savings(birthMonth: string | null = "1975-02") {
  return AssetTrackerDataSchema.parse({
    accounts: [
      {
        id: "savings",
        name: "Cash Lifetime ISA",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        taxWrapper: "lifetime-isa",
        liquidity: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2034-01-01",
        lifetimeIsaAccessDate: "2000-01-01",
      },
    ],
    snapshots: [{ accountId: "savings", date: "2034-12-31", balance: 5000 }],
    household: {
      id: "home",
      activeScope: { kind: "household" },
      members: [
        { id: "alex", displayName: "Alex", birthMonth: "1960-01" },
        { id: "sam", displayName: "Sam", birthMonth: birthMonth ?? undefined },
      ],
    },
    ownership: { accounts: { savings: personalOwnership("sam") } },
  });
}

function forecast(
  data: ReturnType<typeof savings>,
  accessPolicy?: AccountAccessPolicy,
) {
  const account = getAccountDetail(buildRepository(data), "savings");
  if (!account || account.latestBalance == null)
    throw new Error("Missing savings balance");
  return projectRetirementCapital({
    id: "spending",
    label: "Retirement",
    startDate: "2035-01-01",
    endDate: "2035-03-01",
    annualSpending: 12_000,
    withdrawalOrder: [account.id],
    accounts: [{ ...account, balance: account.latestBalance, accessPolicy }],
  });
}

it.each(["property", "debt", "mortgage"])(
  "rejects a Lifetime ISA wrapper on imported %s",
  (assetType) => {
    const data = savings();
    expect(
      AssetTrackerDataSchema.safeParse({
        ...data,
        accounts: [{ ...data.accounts[0], assetType }],
      }).success,
    ).toBe(false);
  },
);

it("keeps imported cash Lifetime ISAs in net worth and out of liquid assets and reserves", () => {
  const data = savings();
  const repository = buildRepository(data);
  expect(getPortfolioPositionSummary(repository)).toMatchObject({
    netWorth: 5000,
    liquidAssets: 0,
  });
  const [account] = data.accounts;
  assert.isDefined(account);
  expect(defaultEmergencyFundAccountPolicy(account).included).toBe(false);
  expect(createAssetTrackerBackup(data).data.accounts[0]).not.toHaveProperty(
    "lifetimeIsaAccessDate",
  );
});

it("uses the sole owner's sixtieth birthday month and recalculates after a profile edit", () => {
  const data = savings();
  const result = forecast(data);
  expect(result.openingRestrictedCapital).toBe(5000);
  expect(result.points[0]).toMatchObject({
    spendingShortfall: 1000,
    withdrawals: [],
  });
  expect(result.points[1]?.withdrawals).toMatchObject([
    { accountId: "savings", taxWrapper: "isa", grossWithdrawal: 1000, tax: 0 },
  ]);
  const sam = data.household.members[1];
  assert.isDefined(sam);
  sam.birthMonth = "1975-01";
  expect(forecast(data).openingAccessibleCapital).toBe(5000);
});

it.each([
  ["2030-01-01", true, [0, 1000, 1000]],
  ["2035-03-01", true, [0, 0, 1000]],
  ["2035-02-01", false, [0, 0, 0]],
] as const)(
  "limits saved access %s with spending enabled %s",
  (accessibleFromDate, canFundOrdinarySpending, withdrawals) => {
    const policy = AccountAccessPolicySchema.parse({
      accessibleFromDate,
      canFundOrdinarySpending,
    });
    expect(
      forecast(savings(), policy).points.map((p) => p.grossWithdrawal),
    ).toEqual(withdrawals);
  },
);

it("honours saved delays and withdrawal fees after applying the age restriction", () => {
  const policy = AccountAccessPolicySchema.parse({
    accessDelayMonths: 2,
    withdrawalFeeRate: 0.2,
    taxTreatment: { kind: "tax-free" },
  });
  const { points } = forecast(savings(), policy);
  expect(points[1]?.grossWithdrawal).toBe(0);
  expect(points[2]).toMatchObject({ grossWithdrawal: 1250, fees: 250 });
});

it("cannot unlock an account without an individual birth month using a saved date", () => {
  const data = savings();
  const saved = AccountAccessPolicySchema.parse({
    accessibleFromDate: "2000-01-01",
    canFundOrdinarySpending: true,
  });
  data.ownership.accounts.savings = equalSharedOwnership(
    data.household.members,
  );
  expect(forecast(data, saved).openingAccessibleCapital).toBe(0);
  expect(forecast(savings(null), saved).openingAccessibleCapital).toBe(0);
});
