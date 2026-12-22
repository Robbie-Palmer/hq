import { describe, expect, it } from "vitest";
import {
  AssetTrackerDataSchema,
  applyAddHouseholdMember,
  applyClearIncomeHistory,
  applyImportAccountHistory,
  applyImportIncomeHistory,
  applyRenameHouseholdMember,
  applySetAccountOwnership,
  applySetActiveHouseholdScope,
  buildRepository,
  capitalFlowOwnershipKey,
  defaultHouseholdFields,
  equalSharedOwnership,
  getNetWorthTimeSeries,
  migrateHouseholdOwnership,
  OwnershipSchema,
  ownershipLabel,
  ownershipShare,
  personalOwnership,
  reconcilePortfolio,
  scopeAssetTrackerData,
  snapshotOwnershipKey,
  validateHouseholdOwnership,
} from "@/app/_projects/personal-finance-app/domain";

function oldSinglePersonData() {
  return {
    accounts: [
      {
        id: "cash",
        name: "Cash",
        provider: "Bank",
        currency: "GBP" as const,
        assetType: "cash" as const,
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
    ],
    snapshots: [{ accountId: "cash", date: "2025-01-31", balance: 1_000 }],
    capitalFlows: [{ accountId: "cash", date: "2025-01-15", amount: 200 }],
    incomeHistory: [
      { date: "2025-01-31", amount: 3_000, currency: "GBP" as const },
    ],
    transfers: [],
    recurringFlows: [],
    plannedExpenditures: [],
    settings: {
      expectedAnnualInflation: 0.025,
      withdrawalRate: 0.04,
      baseCurrency: "GBP" as const,
      valuationMaxAgeDays: 7,
    },
  };
}

describe("browser household ownership", () => {
  it("migrates old single-person data without changing financial records", () => {
    const data = AssetTrackerDataSchema.parse(oldSinglePersonData());

    expect(data.household.members).toEqual([
      { id: "primary", displayName: "Me" },
    ]);
    expect(data.accounts).toEqual(oldSinglePersonData().accounts);
    expect(data.snapshots).toEqual(oldSinglePersonData().snapshots);
    expect(data.ownership.accounts.cash).toEqual(personalOwnership("primary"));
    expect(
      data.ownership.snapshots[snapshotOwnershipKey("cash", "2025-01-31")],
    ).toEqual(personalOwnership("primary"));
  });

  it("filters personal records and allocates shared values by recorded shares", () => {
    const migrated = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const withMembers = AssetTrackerDataSchema.parse({
      ...migrated,
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      ownership: {
        ...migrated.ownership,
        accounts: { cash: personalOwnership("primary") },
        snapshots: {
          [snapshotOwnershipKey("cash", "2025-01-31")]:
            personalOwnership("primary"),
        },
        capitalFlows: {
          "cash\u00002025-01-15\u0000personalSaving":
            personalOwnership("primary"),
        },
        incomeHistory: {
          "2025-01-31": {
            kind: "shared",
            shares: [
              { memberId: "primary", share: 0.75 },
              { memberId: "sam", share: 0.25 },
            ],
          },
        },
      },
    });

    const alex = scopeAssetTrackerData({
      ...withMembers,
      household: {
        ...withMembers.household,
        activeScope: { kind: "member", memberId: "primary" },
      },
    });
    const sam = scopeAssetTrackerData({
      ...withMembers,
      household: {
        ...withMembers.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });

    expect(alex.snapshots[0]?.balance).toBe(1_000);
    expect(alex.incomeHistory[0]?.amount).toBe(2_250);
    expect(sam.accounts).toEqual([]);
    expect(sam.incomeHistory[0]?.amount).toBe(750);
    expect(withMembers.incomeHistory[0]?.amount).toBe(3_000);
  });

  it("updates existing account records when ownership becomes shared", () => {
    const migrated = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const data = AssetTrackerDataSchema.parse({
      ...migrated,
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      ownership: {
        ...migrated.ownership,
        accounts: { cash: personalOwnership("primary") },
        snapshots: {
          [snapshotOwnershipKey("cash", "2025-01-31")]:
            personalOwnership("primary"),
        },
      },
    });
    const shared = equalSharedOwnership(data.household.members);
    const updated = applySetAccountOwnership(data, {
      accountId: "cash",
      ownership: shared,
    });
    const samData = scopeAssetTrackerData({
      ...updated,
      household: {
        ...updated.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });

    expect(samData.snapshots[0]?.balance).toBe(500);
    expect(getNetWorthTimeSeries(buildRepository(samData)).at(-1)?.total).toBe(
      500,
    );
    expect(getNetWorthTimeSeries(buildRepository(updated)).at(-1)?.total).toBe(
      1_000,
    );
  });

  it("keeps future cash-flow ownership tied to its first-stage account", () => {
    const migrated = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const data = AssetTrackerDataSchema.parse({
      ...migrated,
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      accounts: [
        migrated.accounts[0],
        {
          id: "sam-cash",
          name: "Sam cash",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          createdAt: "2025-01-01",
        },
      ],
      futureCashFlows: [
        {
          id: "staged-commitment",
          name: "Staged commitment",
          kind: "commitment",
          currency: "GBP",
          stages: [
            {
              id: "deposit",
              fromAccountId: "cash",
              dueDate: "2025-12-01",
              amount: 500,
            },
            {
              id: "balance",
              fromAccountId: "sam-cash",
              dueDate: "2026-01-01",
              amount: 1_000,
            },
          ],
        },
      ],
      ownership: {
        ...migrated.ownership,
        accounts: {
          cash: personalOwnership("primary"),
          "sam-cash": personalOwnership("sam"),
        },
        futureCashFlows: {
          "staged-commitment": personalOwnership("primary"),
        },
      },
    });
    const shared = equalSharedOwnership(data.household.members);

    const laterStageUpdated = applySetAccountOwnership(data, {
      accountId: "sam-cash",
      ownership: shared,
    });
    const firstStageUpdated = applySetAccountOwnership(data, {
      accountId: "cash",
      ownership: shared,
    });

    expect(
      laterStageUpdated.ownership.futureCashFlows["staged-commitment"],
    ).toEqual(personalOwnership("primary"));
    expect(
      firstStageUpdated.ownership.futureCashFlows["staged-commitment"],
    ).toEqual(shared);
  });

  it("uses a receipt destination for ownership and scales its cash breakdown", () => {
    const migrated = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const household = {
      members: [
        { id: "primary", displayName: "Alex" },
        { id: "sam", displayName: "Sam" },
      ],
      activeScope: { kind: "member" as const, memberId: "sam" },
    };
    const shared = equalSharedOwnership(household.members);
    const data = AssetTrackerDataSchema.parse({
      ...migrated,
      household,
      futureCashFlows: [
        {
          id: "redundancy-payment",
          name: "Redundancy payment",
          kind: "commitment",
          currency: "GBP",
          stages: [
            {
              id: "receipt-1",
              direction: "receipt",
              toAccountId: "cash",
              dueDate: "2025-12-01",
              amount: 1_000,
              amountBreakdown: {
                grossAmount: 1_300,
                taxAmount: 200,
                feeAmount: 50,
                deductions: [{ label: "Other", amount: 50 }],
                netAmount: 1_000,
                sourceNotes: "Employer estimate",
                calculationLineage: ["estimate-v1"],
              },
              actuals: [
                {
                  id: "receipt-actual",
                  date: "2025-11-30",
                  amount: 200,
                  direction: "receipt",
                },
              ],
            },
          ],
        },
      ],
      ownership: {
        ...migrated.ownership,
        accounts: { cash: shared },
        futureCashFlows: { "redundancy-payment": shared },
      },
    });

    const scoped = scopeAssetTrackerData(data);
    const receipt = scoped.futureCashFlows[0]?.stages[0];
    expect(receipt).toMatchObject({
      direction: "receipt",
      toAccountId: "cash",
      amount: 500,
      amountBreakdown: {
        grossAmount: 650,
        taxAmount: 100,
        feeAmount: 25,
        deductions: [{ label: "Other", amount: 25 }],
        netAmount: 500,
        sourceNotes: "Employer estimate",
        calculationLineage: ["estimate-v1"],
      },
      actuals: [{ amount: 100, direction: "receipt" }],
    });

    const reassigned = applySetAccountOwnership(data, {
      accountId: "cash",
      ownership: personalOwnership("sam"),
    });
    expect(reassigned.ownership.futureCashFlows["redundancy-payment"]).toEqual(
      personalOwnership("sam"),
    );
  });

  it("scales dated and undated group costs with the decision owner's share", () => {
    const members = [
      { id: "primary", displayName: "Alex" },
      { id: "sam", displayName: "Sam" },
    ];
    const shared = equalSharedOwnership(members);
    const costs = [
      { id: "fee", name: "Fee", amount: 100, date: "2025-02-01" },
      { id: "food", name: "Food", amount: 30 },
      { id: "fare", name: "Fare", date: "2025-02-02" },
    ];
    const data = AssetTrackerDataSchema.parse({
      ...oldSinglePersonData(),
      household: { members, activeScope: { kind: "household" } },
      ownership: {
        accounts: { cash: shared },
        futureCashFlows: { trip: shared },
      },
      futureCashFlows: [
        {
          id: "trip",
          name: "Trip",
          currency: "GBP",
          kind: "decision",
          groups: [
            {
              id: "travel",
              name: "Travel",
              status: "committed",
              unresolvedCosts: costs,
            },
            { id: "other", name: "Other", status: "considering" },
          ],
          stages: [
            {
              id: "booking",
              groupId: "travel",
              fromAccountId: "cash",
              expectedDate: "2025-02-01",
              minimumAmount: 100,
              expectedAmount: 200,
              maximumAmount: 300,
            },
          ],
        },
      ],
    });
    const scoped = scopeAssetTrackerData({
      ...data,
      household: {
        ...data.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });
    expect(scoped.futureCashFlows[0]).toMatchObject({
      stages: [{ expectedAmount: 100 }],
      groups: [
        { unresolvedCosts: [{ amount: 50 }, { amount: 15 }, costs[2]] },
        { id: "other" },
      ],
    });
    expect(scopeAssetTrackerData(data).futureCashFlows[0]).toMatchObject({
      groups: [{ unresolvedCosts: costs }, { id: "other" }],
    });
  });

  it("removes scoped references to accounts and future cash flows that were dropped", () => {
    const migrated = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const data = AssetTrackerDataSchema.parse({
      ...migrated,
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "member", memberId: "sam" },
      },
      accounts: [
        migrated.accounts[0],
        {
          id: "sam-cash",
          name: "Sam cash",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          createdAt: "2025-01-01",
        },
      ],
      futureCashFlows: [
        {
          id: "primary-commitment",
          name: "Primary commitment",
          kind: "commitment",
          currency: "GBP",
          stages: [
            {
              id: "payment",
              fromAccountId: "cash",
              dueDate: "2025-12-01",
              amount: 500,
            },
          ],
        },
        {
          id: "sam-decision",
          name: "Sam decision",
          kind: "decision",
          currency: "GBP",
          dependencyIds: ["primary-commitment"],
          alternativeToIds: ["primary-commitment"],
          stages: [
            {
              id: "choice",
              fromAccountId: "sam-cash",
              expectedDate: "2025-12-01",
              minimumAmount: 100,
              expectedAmount: 200,
              maximumAmount: 300,
            },
          ],
        },
      ],
      planningCases: [
        {
          id: "shared-project",
          name: "Shared project",
          checklistItems: [
            {
              id: "settle-costs",
              title: "Settle costs",
              category: "Finance",
              owner: "Alex",
              financialLinks: [
                { kind: "commitment", recordId: "primary-commitment" },
                { kind: "decision", recordId: "sam-decision" },
              ],
              statusHistory: [
                {
                  status: "not_started",
                  changedAt: "2025-01-01T12:00:00Z",
                  changedBy: "Alex",
                },
              ],
            },
          ],
        },
      ],
      forecastAssumptionSets: [
        {
          id: "shared-income-v1",
          seriesId: "shared-income",
          name: "Shared income",
          version: 1,
          status: "active",
          createdAt: "2025-01-31T12:00:00Z",
          assumptions: [
            {
              id: "income-change",
              name: "Income change",
              kind: "income",
              startDate: "2025-06-01",
              monthlyChange: {
                minimum: 100,
                expected: 200,
                maximum: 300,
              },
              currency: "GBP",
              ownership: {
                kind: "shared",
                shares: [
                  { memberId: "primary", share: 0.5 },
                  { memberId: "sam", share: 0.5 },
                ],
              },
              accountId: "cash",
              source: { kind: "manual-take-home" },
            },
          ],
        },
      ],
      ownership: {
        ...migrated.ownership,
        accounts: {
          cash: personalOwnership("primary"),
          "sam-cash": personalOwnership("sam"),
        },
      },
    });

    const scoped = scopeAssetTrackerData(data);

    expect(scoped.futureCashFlows).toMatchObject([
      {
        id: "sam-decision",
        dependencyIds: [],
        alternativeToIds: [],
      },
    ]);
    expect(scoped.forecastAssumptionSets[0]?.assumptions).toEqual([]);
    expect(scoped.planningCases[0]?.checklistItems[0]?.financialLinks).toEqual([
      { kind: "decision", recordId: "sam-decision" },
    ]);
    expect(() => buildRepository(scoped)).not.toThrow();
  });

  it("applies reviewed import ownership to every committed row", () => {
    const migrated = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const householdData = AssetTrackerDataSchema.parse({
      ...migrated,
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      ownership: {
        ...migrated.ownership,
        accounts: { cash: personalOwnership("primary") },
        snapshots: {
          [snapshotOwnershipKey("cash", "2025-01-31")]:
            personalOwnership("primary"),
        },
      },
    });
    const sam = personalOwnership("sam");
    const withBalances = applyImportAccountHistory(householdData, {
      accountId: "cash",
      balances: [{ date: "2025-02-28", value: 1_400 }],
      capitalFlows: [{ date: "2025-02-15", value: 300 }],
      ownership: sam,
    });
    const withIncome = applyImportIncomeHistory(withBalances, {
      income: [
        { date: "2025-01-31", amount: 4_000 },
        { date: "2025-02-28", amount: 4_100 },
      ],
      ownership: sam,
    });

    expect(withIncome.ownership.accounts.cash).toEqual(sam);
    expect(
      withIncome.ownership.snapshots[
        snapshotOwnershipKey("cash", "2025-02-28")
      ],
    ).toEqual(sam);
    expect(
      withIncome.ownership.capitalFlows[
        "cash\u00002025-02-15\u0000personalSaving"
      ],
    ).toEqual(sam);
    expect(withIncome.ownership.incomeHistory["2025-01-31"]).toEqual(
      personalOwnership("primary"),
    );
    expect(
      withIncome.incomeHistory.filter((row) => row.memberId === "sam"),
    ).toHaveLength(2);
    const retry = applyImportIncomeHistory(withIncome, {
      income: [{ date: "2025-02-28", amount: 4200 }],
      ownership: sam,
    });
    const combined = applyImportIncomeHistory(retry, {
      income: [{ date: "2025-02-28", amount: 3100 }],
      ownership: personalOwnership("primary"),
    });
    const repository = buildRepository(combined);
    expect(repository.incomeHistory.map((r) => r.amount)).toEqual([7000, 7300]);
    expect(reconcilePortfolio(repository).at(-1)?.income).toEqual(7300);
    for (const [memberId, expected] of [
      ["primary", [3000, 3100]],
      ["sam", [4000, 4200]],
    ] as const) {
      const scoped = scopeAssetTrackerData({
        ...combined,
        household: {
          ...combined.household,
          activeScope: { kind: "member", memberId },
        },
      });
      expect(scoped.incomeHistory.map((r) => r.amount)).toEqual(expected);
    }
  });

  it("updates legacy personal receipts by their saved owner even on the primary pay date", () => {
    const date = "2025-01-31";
    const ownership = personalOwnership("sam");
    const legacy = AssetTrackerDataSchema.parse({
      ...oldSinglePersonData(),
      household: {
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      ownership: { incomeHistory: { [date]: ownership } },
    });
    const pasted = applyImportIncomeHistory(legacy, {
      income: [{ date, amount: 0.1 }],
    });
    expect(applyClearIncomeHistory(pasted).incomeHistory).toEqual(
      legacy.incomeHistory,
    );
    const corrected = applyImportIncomeHistory(pasted, {
      income: [{ date, amount: 0.2 }],
      ownership,
    });
    expect(corrected.ownership.incomeHistory).toEqual({});
    expect(buildRepository(corrected).incomeHistory).toEqual([
      { date, amount: 0.3, currency: "GBP" },
    ]);
    expect(() =>
      applyImportIncomeHistory(legacy, {
        income: [{ date, amount: 100 }],
        ownership: equalSharedOwnership(legacy.household.members),
      }),
    ).toThrow(/Select one person/);
  });

  it("rounds same-day household income once regardless of receipt order", () => {
    const date = "2025-01-31";
    const data = AssetTrackerDataSchema.parse({
      ...oldSinglePersonData(),
      household: {
        members: ["alex", "sam", "jo"].map((id) => ({ id, displayName: id })),
        activeScope: { kind: "household" },
      },
      incomeHistory: [
        { date, memberId: "alex", amount: 100.004 },
        { date, memberId: "sam", amount: 200.004 },
        { date, memberId: "jo", amount: 300 },
      ],
    });
    const expected = [{ date, amount: 600.01, currency: "GBP" }];
    expect(buildRepository(data).incomeHistory).toEqual(expected);
    expect(
      buildRepository({
        ...data,
        incomeHistory: data.incomeHistory.toReversed(),
      }).incomeHistory,
    ).toEqual(expected);
  });

  it("rejects unknown owners, overlapping totals and mixed currencies on the same date", () => {
    const data = applyAddHouseholdMember(
      AssetTrackerDataSchema.parse(oldSinglePersonData()),
      { displayName: "Sam" },
    );
    const row = { date: "2025-01-31", amount: 100, currency: "GBP" } as const;
    const withReceipt = (memberId: string, currency: "GBP" | "USD" = "GBP") =>
      buildRepository({
        ...data,
        incomeHistory: [...data.incomeHistory, { ...row, memberId, currency }],
      });
    expect(() => withReceipt("missing")).toThrow(/unknown household member/);
    expect(() => withReceipt("primary")).toThrow(/Duplicate income record/);
    expect(() => withReceipt("sam", "USD")).toThrow(/same currency/);
    data.ownership.incomeHistory[row.date] = equalSharedOwnership(
      data.household.members,
    );
    expect(() => withReceipt("sam")).toThrow(/Shared income overlaps/);
  });

  it("validates shared ownership and formats known and unknown owners", () => {
    expect(
      OwnershipSchema.safeParse({
        kind: "shared",
        shares: [
          { memberId: "alex", share: 0.5 },
          { memberId: "alex", share: 0.5 },
        ],
      }).success,
    ).toBe(false);
    expect(
      OwnershipSchema.safeParse({
        kind: "shared",
        shares: [
          { memberId: "alex", share: 0.6 },
          { memberId: "sam", share: 0.3 },
        ],
      }).success,
    ).toBe(false);

    expect(equalSharedOwnership([])).toEqual(personalOwnership("primary"));
    expect(equalSharedOwnership([{ id: "alex", displayName: "Alex" }])).toEqual(
      personalOwnership("alex"),
    );
    expect(ownershipShare(personalOwnership("alex"), "sam")).toBe(0);
    expect(
      ownershipShare(
        {
          kind: "shared",
          shares: [
            { memberId: "alex", share: 0.75 },
            { memberId: "sam", share: 0.25 },
          ],
        },
        "jo",
      ),
    ).toBe(0);
    expect(
      ownershipLabel(personalOwnership("missing"), [
        { id: "alex", displayName: "Alex" },
      ]),
    ).toBe("Unknown member");
    expect(
      ownershipLabel(
        {
          kind: "shared",
          shares: [
            { memberId: "alex", share: 0.75 },
            { memberId: "missing", share: 0.25 },
          ],
        },
        [{ id: "alex", displayName: "Alex" }],
      ),
    ).toBe("Alex 75%, Unknown member 25%");
  });

  it("keeps stable member IDs and rejects references outside the roster", () => {
    const original = AssetTrackerDataSchema.parse(oldSinglePersonData());
    const sam = applyAddHouseholdMember(original, { displayName: "Sam" });
    const sam2 = applyAddHouseholdMember(sam, { displayName: "Sam" });
    const sam3 = applyAddHouseholdMember(sam2, { displayName: "Sam" });
    const symbol = applyAddHouseholdMember(sam3, { displayName: "✨" });
    const renamed = applyRenameHouseholdMember(symbol, {
      memberId: "sam",
      displayName: "Samantha",
    });

    expect(renamed.household.members).toEqual([
      { id: "primary", displayName: "Me" },
      { id: "sam", displayName: "Samantha" },
      { id: "sam-2", displayName: "Sam" },
      { id: "sam-3", displayName: "Sam" },
      { id: "member", displayName: "✨" },
    ]);
    expect(
      applySetActiveHouseholdScope(renamed, {
        kind: "member",
        memberId: "sam",
      }).household.activeScope,
    ).toEqual({ kind: "member", memberId: "sam" });
    expect(
      applySetActiveHouseholdScope(renamed, { kind: "household" }).household
        .activeScope,
    ).toEqual({ kind: "household" });

    expect(() =>
      applyRenameHouseholdMember(renamed, {
        memberId: "missing",
        displayName: "Nobody",
      }),
    ).toThrow('Unknown household member "missing"');
    expect(() =>
      applySetActiveHouseholdScope(renamed, {
        kind: "member",
        memberId: "missing",
      }),
    ).toThrow('Unknown household member "missing"');
    expect(() =>
      applySetAccountOwnership(renamed, {
        accountId: "missing",
        ownership: personalOwnership("sam"),
      }),
    ).toThrow('Unknown account "missing"');
    expect(() =>
      applySetAccountOwnership(renamed, {
        accountId: "cash",
        ownership: personalOwnership("missing"),
      }),
    ).toThrow('Ownership references unknown household member "missing"');
  });

  it("migrates every record family from its related account owner", () => {
    const fields = defaultHouseholdFields();
    const migrated = migrateHouseholdOwnership({
      ...fields,
      accounts: [{ id: "cash" }],
      snapshots: [{ accountId: "cash", date: "2025-01-31" }],
      capitalFlows: [{ accountId: "cash", date: "2025-01-15" }],
      incomeHistory: [{ date: "2025-01-31" }],
      transfers: [
        { id: "incoming", toAccountId: "cash" },
        { id: "outgoing", fromAccountId: "cash" },
        { id: "unlinked" },
      ],
      recurringFlows: [
        { id: "salary", toAccountId: "cash" },
        { id: "spending", fromAccountId: "cash" },
      ],
      plannedExpenditures: [{ id: "holiday", fromAccountId: "cash" }],
      futureCashFlows: [],
      holdingObservations: [{ id: "holding", accountId: "cash" }],
    });

    for (const collection of Object.values(migrated.ownership)) {
      for (const ownership of Object.values(collection)) {
        expect(ownership).toEqual(personalOwnership("primary"));
      }
    }
  });

  it("scales shared transfers, recurring flows, plans, and holdings", () => {
    const shared = {
      kind: "shared" as const,
      shares: [
        { memberId: "primary", share: 0.6 },
        { memberId: "sam", share: 0.4 },
      ],
    };
    const data = AssetTrackerDataSchema.parse({
      ...oldSinglePersonData(),
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "member", memberId: "sam" },
      },
      accounts: [
        oldSinglePersonData().accounts[0],
        {
          id: "stocks",
          name: "Stocks",
          provider: "Broker",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0.05,
          linkedAccountId: "cash",
          createdAt: "2025-01-01",
        },
      ],
      snapshots: [
        { accountId: "cash", date: "2025-01-31", balance: 1_000 },
        { accountId: "stocks", date: "2025-01-31", balance: 2_000 },
      ],
      capitalFlows: [{ accountId: "cash", date: "2025-01-15", amount: 200 }],
      transfers: [
        {
          id: "transfer",
          date: "2025-01-20",
          fromAccountId: "cash",
          toAccountId: "stocks",
          amount: 100,
          fromAmount: 110,
          toAmount: 95,
          feeAmount: 5,
        },
      ],
      recurringFlows: [
        {
          id: "salary",
          name: "Salary",
          toAccountId: "cash",
          amount: 500,
          grossAmount: 600,
          compensationKind: "takeHomeIncome",
          currency: "GBP",
          frequency: "monthly",
          startDate: "2025-01-01",
        },
      ],
      plannedExpenditures: [
        {
          id: "holiday",
          name: "Holiday",
          amount: 1_000,
          date: "2025-12-01",
          fromAccountId: "cash",
        },
      ],
      forecastAssumptionSets: [
        {
          id: "household-v1",
          seriesId: "household",
          name: "Household",
          version: 1,
          status: "active",
          createdAt: "2025-01-31T12:00:00Z",
          assumptions: [
            {
              id: "temporary-cost",
              name: "Temporary cost",
              kind: "expenditure",
              startDate: "2025-06-01",
              monthlyChange: {
                minimum: 100,
                expected: 200,
                maximum: 300,
              },
              currency: "GBP",
              ownership: shared,
              source: { kind: "manual" },
            },
          ],
        },
      ],
      instruments: [
        { id: "fund", symbol: "FUND", name: "Fund", currency: "GBP" },
      ],
      holdingObservations: [
        {
          id: "holding",
          accountId: "stocks",
          instrumentId: "fund",
          quantity: 10,
          validAt: "2025-01-31",
          acceptedAt: "2025-01-31T12:00:00Z",
          source: { kind: "manual", id: "test" },
        },
      ],
      ownership: {
        accounts: { cash: shared, stocks: shared },
        snapshots: {
          [snapshotOwnershipKey("cash", "2025-01-31")]: shared,
          [snapshotOwnershipKey("stocks", "2025-01-31")]: shared,
        },
        capitalFlows: {
          [capitalFlowOwnershipKey({
            accountId: "cash",
            date: "2025-01-15",
          })]: shared,
        },
        incomeHistory: { "2025-01-31": shared },
        transfers: { transfer: shared },
        recurringFlows: { salary: shared },
        plannedExpenditures: { holiday: shared },
        holdingObservations: { holding: shared },
      },
    });

    const scoped = scopeAssetTrackerData(data);
    const reassigned = applySetAccountOwnership(data, {
      accountId: "stocks",
      ownership: personalOwnership("primary"),
    });
    const cashReassigned = applySetAccountOwnership(data, {
      accountId: "cash",
      ownership: personalOwnership("primary"),
    });

    expect(scoped.snapshots.map(({ balance }) => balance)).toEqual([400, 800]);
    expect(scoped.capitalFlows[0]?.amount).toBe(80);
    expect(scoped.incomeHistory[0]?.amount).toBe(1_200);
    expect(scoped.transfers[0]).toMatchObject({
      amount: 40,
      fromAmount: 44,
      toAmount: 38,
      feeAmount: 2,
    });
    expect(scoped.recurringFlows[0]).toMatchObject({
      amount: 200,
      grossAmount: 240,
    });
    expect(scoped.plannedExpenditures[0]?.amount).toBe(400);
    const scopedCommitment = scoped.futureCashFlows[0];
    expect(scopedCommitment?.kind).toBe("commitment");
    if (scopedCommitment?.kind !== "commitment") {
      throw new Error("fixture has no migrated commitment");
    }
    expect(scopedCommitment.stages[0]?.amount).toBe(400);
    expect(scoped.forecastAssumptionSets[0]?.assumptions[0]).toMatchObject({
      monthlyChange: { minimum: 40, expected: 80, maximum: 120 },
      ownership: personalOwnership("sam"),
    });
    expect(scoped.holdingObservations?.[0]?.quantity).toBe(4);
    expect(reassigned.ownership.holdingObservations.holding).toEqual(
      personalOwnership("primary"),
    );
    expect(reassigned.ownership.transfers.transfer).toEqual(
      personalOwnership("primary"),
    );
    expect(cashReassigned.ownership.recurringFlows.salary).toEqual(
      personalOwnership("primary"),
    );
    expect(cashReassigned.ownership.plannedExpenditures.holiday).toEqual(
      personalOwnership("primary"),
    );
    expect(cashReassigned.ownership.futureCashFlows.holiday).toEqual(
      personalOwnership("primary"),
    );
  });

  it("rejects duplicate, inactive, and unknown household references", () => {
    const data = AssetTrackerDataSchema.parse(oldSinglePersonData());
    expect(() =>
      validateHouseholdOwnership({
        ...data,
        household: {
          id: data.household.id,
          members: [
            { id: "primary", displayName: "Alex" },
            { id: "primary", displayName: "Sam" },
          ],
          activeScope: { kind: "household" },
        },
      }),
    ).toThrow("Household member IDs must be unique");
    expect(() =>
      validateHouseholdOwnership({
        ...data,
        household: {
          ...data.household,
          activeScope: { kind: "member", memberId: "missing" },
        },
      }),
    ).toThrow('Ownership references unknown household member "missing"');
    expect(() =>
      validateHouseholdOwnership({
        ...data,
        ownership: {
          ...data.ownership,
          accounts: { cash: personalOwnership("missing") },
        },
      }),
    ).toThrow('Ownership references unknown household member "missing"');
  });
});

it("allocates shared mortgage fees, overpayments and allowances without changing the household terms", () => {
  const data = AssetTrackerDataSchema.parse(oldSinglePersonData());
  const members = [
    ...data.household.members,
    { id: "sam", displayName: "Sam" },
  ];
  const date = "2025-02-01";
  const mortgageTerms = {
    firstPaymentDate: date,
    remainingTermMonths: 12,
    fees: [{ date, amount: 20 }],
    overpayments: [{ date, amount: 100 }],
    overpaymentAllowance: { amount: 60, chargeRate: 0.1 },
    termChanges: [],
  };
  data.accounts.push({
    id: "loan",
    name: "Loan",
    assetType: "mortgage",
    currency: "GBP",
    createdAt: "2025-01-01",
    provider: "Bank",
    expectedAnnualReturn: 0,
    mortgageTerms,
  });
  data.ownership.accounts.loan = equalSharedOwnership(members);
  data.household = {
    ...data.household,
    members,
    activeScope: { kind: "member", memberId: "sam" },
  };
  expect(scopeAssetTrackerData(data).accounts[0]?.mortgageTerms).toMatchObject({
    fees: [{ date, amount: 10 }],
    overpayments: [{ date, amount: 50 }],
    overpaymentAllowance: { amount: 30, chargeRate: 0.1 },
  });
  expect(mortgageTerms.fees[0]?.amount).toBe(20);
});
