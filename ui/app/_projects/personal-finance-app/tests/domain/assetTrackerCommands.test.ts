import { describe, expect, it } from "vitest";
import {
  AssetTrackerCommandError,
  applyAddCashFlowDecision,
  applyAddCommitment,
  applyAddForecastAssumption,
  applyAddPlannedExpenditure as applyAddPlannedExpenditureDomain,
  applyAddRecurringFlow as applyAddRecurringFlowDomain,
  applyClearAccountHistory,
  applyClearIncomeHistory,
  applyCloseAccount,
  applyCreateAccount as applyCreateAccountDomain,
  applyCreateForecastAssumptionSet,
  applyCreatePlanningCase,
  applyDeleteCapitalFlow,
  applyDeleteForecastAssumption,
  applyDeletePlannedExpenditure,
  applyDeleteRecurringFlow,
  applyDeleteSnapshot,
  applyImportAccountHistory,
  applyImportIncomeHistory,
  applyMaterializeFlow,
  applyRecordActualCashFlow,
  applyRecordBalance,
  applyRecordTransfer,
  applySaveMortgageScenario,
  applySetAccountLiquidity,
  applySetBaseCurrency,
  applySetCashFlowDecisionStatus,
  applySetCommitmentStatus,
  applySetExpectedReturn,
  applySetInflation,
  applySetNetWorthTarget,
  applySetWithdrawalRate,
  applyUpdateCashFlowDecision,
  applyVersionForecastAssumptionSet,
  formatAssetTrackerError,
} from "@/app/_projects/personal-finance-app/domain/assetTrackerCommands";
import {
  type AssetTrackerData,
  AssetTrackerDataError,
  AssetTrackerDataSchema,
} from "@/app/_projects/personal-finance-app/domain/assetTrackerData";
import {
  activeForecastAssumptions,
  ForecastAssumptionSchema,
} from "@/app/_projects/personal-finance-app/domain/forecastAssumption";
import { futureCashFlowForecastItems } from "@/app/_projects/personal-finance-app/domain/futureCashFlow";
import {
  defaultHouseholdFields,
  snapshotOwnershipKey,
} from "@/app/_projects/personal-finance-app/domain/household";
import { flowOccurrenceDates } from "@/app/_projects/personal-finance-app/domain/recurringFlow";

const TEST_AS_OF_DATE = "2026-01-01";
const applyCreateAccount = (
  data: AssetTrackerData,
  input: Parameters<typeof applyCreateAccountDomain>[1],
) => applyCreateAccountDomain(data, input, TEST_AS_OF_DATE);
const applyAddRecurringFlow = (
  data: AssetTrackerData,
  input: Parameters<typeof applyAddRecurringFlowDomain>[1],
) => applyAddRecurringFlowDomain(data, input, TEST_AS_OF_DATE);
const applyAddPlannedExpenditure = (
  data: AssetTrackerData,
  input: Parameters<typeof applyAddPlannedExpenditureDomain>[1],
) => applyAddPlannedExpenditureDomain(data, input, TEST_AS_OF_DATE);

function baseData(): AssetTrackerData {
  return {
    ...defaultHouseholdFields(),
    accounts: [
      {
        id: "stocks-isa",
        name: "Stocks ISA",
        provider: "Vanguard",
        currency: "GBP",
        assetType: "stocks",
        expectedAnnualReturn: 0.07,
        createdAt: "2023-01-15",
      },
      {
        id: "savings",
        name: "Savings",
        provider: "Marcus",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0.04,
        createdAt: "2022-01-01",
      },
      {
        id: "credit-card",
        name: "Credit Card",
        provider: "Amex",
        currency: "GBP",
        assetType: "debt",
        expectedAnnualReturn: 0.249,
        createdAt: "2022-01-01",
      },
      {
        id: "old-pension",
        name: "Old Pension",
        provider: "Aviva",
        currency: "GBP",
        assetType: "stocks",
        expectedAnnualReturn: 0.06,
        createdAt: "2018-01-01",
        closedAt: "2023-06-30",
      },
    ],
    snapshots: [
      { accountId: "stocks-isa", date: "2024-01-01", balance: 10000 },
      { accountId: "stocks-isa", date: "2024-06-01", balance: 12000 },
      { accountId: "savings", date: "2024-06-01", balance: 5000 },
      { accountId: "credit-card", date: "2024-06-01", balance: -800 },
      { accountId: "old-pension", date: "2023-06-30", balance: 0 },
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

describe("applyCreateAccount", () => {
  it("creates an account with a slugified ID", () => {
    const { data, account } = applyCreateAccount(baseData(), {
      name: "Marcus Savings",
      provider: "Goldman Sachs",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.045,
      openingDate: "2024-01-01",
    });

    expect(account.id).toBe("marcus-savings");
    expect(account.createdAt).toBe("2024-01-01");
    expect(data.accounts).toHaveLength(5);
    expect(data.snapshots).toHaveLength(5);
  });

  it("suffixes the ID when the slug is already taken", () => {
    const { account } = applyCreateAccount(baseData(), {
      name: "Stocks ISA",
      provider: "Trading 212",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0.07,
    });

    expect(account.id).toBe("stocks-isa-2");
    expect(account.createdAt).toBe(TEST_AS_OF_DATE);
  });

  it("records the opening balance as a snapshot", () => {
    const { data, account } = applyCreateAccount(baseData(), {
      name: "Premium Bonds",
      provider: "NS&I",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.04,
      openingBalance: 5000,
      openingDate: "2024-03-01",
    });

    expect(data.snapshots).toContainEqual({
      accountId: account.id,
      date: "2024-03-01",
      balance: 5000,
    });
  });

  it("records an account owner with its opening balance", () => {
    const { data, account } = applyCreateAccount(baseData(), {
      name: "Partner savings",
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.03,
      openingBalance: 2_500,
      openingDate: "2025-12-01",
      ownership: { kind: "personal", memberId: "primary" },
    });

    expect(data.ownership.accounts[account.id]).toEqual({
      kind: "personal",
      memberId: "primary",
    });
    expect(
      data.ownership.snapshots[snapshotOwnershipKey(account.id, "2025-12-01")],
    ).toEqual({ kind: "personal", memberId: "primary" });
  });

  it("links a mortgage to an existing account", () => {
    const { account } = applyCreateAccount(baseData(), {
      name: "Home Mortgage",
      provider: "Nationwide",
      currency: "GBP",
      assetType: "mortgage",
      expectedAnnualReturn: 0.045,
      linkedAccountId: "savings",
    });

    expect(account.linkedAccountId).toBe("savings");
  });

  it("rejects linking to an unknown account", () => {
    expect(() =>
      applyCreateAccount(baseData(), {
        name: "Home Mortgage",
        provider: "Nationwide",
        currency: "GBP",
        assetType: "mortgage",
        expectedAnnualReturn: 0.045,
        linkedAccountId: "ghost",
      }),
    ).toThrow(/Account not found/);
  });

  it("rejects an empty name", () => {
    expect(() =>
      applyCreateAccount(baseData(), {
        name: "  ",
        provider: "Anywhere",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0.01,
      }),
    ).toThrow();
  });

  it("rejects a name that produces no slug", () => {
    expect(() =>
      applyCreateAccount(baseData(), {
        name: "!!!",
        provider: "Anywhere",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0.01,
      }),
    ).toThrow(AssetTrackerCommandError);
  });

  it("does not mutate the input data", () => {
    const data = baseData();
    applyCreateAccount(data, {
      name: "New Account",
      provider: "Provider",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.02,
      openingBalance: 100,
    });

    expect(data).toEqual(baseData());
  });
});

describe("applyRecordBalance", () => {
  it("appends a new snapshot", () => {
    const next = applyRecordBalance(baseData(), {
      accountId: "stocks-isa",
      date: "2024-12-01",
      balance: 13500,
    });

    expect(next.snapshots).toHaveLength(6);
    expect(next.snapshots).toContainEqual({
      accountId: "stocks-isa",
      date: "2024-12-01",
      balance: 13500,
    });
  });

  it("replaces an existing snapshot for the same account and date", () => {
    const next = applyRecordBalance(baseData(), {
      accountId: "stocks-isa",
      date: "2024-06-01",
      balance: 12345,
    });

    expect(next.snapshots).toHaveLength(5);
    expect(next.snapshots).toContainEqual({
      accountId: "stocks-isa",
      date: "2024-06-01",
      balance: 12345,
    });
  });

  it("rejects an unknown account", () => {
    expect(() =>
      applyRecordBalance(baseData(), {
        accountId: "ghost",
        date: "2024-01-01",
        balance: 100,
      }),
    ).toThrow(/Account not found/);
  });

  it("rejects a balance after the account closed", () => {
    expect(() =>
      applyRecordBalance(baseData(), {
        accountId: "old-pension",
        date: "2024-01-01",
        balance: 100,
      }),
    ).toThrow(/closed on 2023-06-30/);
  });

  it("allows backfilling history before the closure date", () => {
    const next = applyRecordBalance(baseData(), {
      accountId: "old-pension",
      date: "2022-01-01",
      balance: 15000,
    });

    expect(next.snapshots).toContainEqual({
      accountId: "old-pension",
      date: "2022-01-01",
      balance: 15000,
    });
  });

  it("allows negative balances for liabilities", () => {
    const next = applyRecordBalance(baseData(), {
      accountId: "credit-card",
      date: "2024-12-01",
      balance: -1500,
    });

    expect(next.snapshots).toContainEqual({
      accountId: "credit-card",
      date: "2024-12-01",
      balance: -1500,
    });
  });
});

describe("applyImportAccountHistory", () => {
  it("atomically upserts balances and signed deposits or withdrawals", () => {
    const next = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [
        { date: "2024-06-01", value: 12500 },
        { date: "2024-12-01", value: 14000 },
      ],
      capitalFlows: [
        { date: "2024-06-01", value: 2500 },
        { date: "2024-12-01", value: -500 },
      ],
    });

    expect(next.snapshots.filter((s) => s.accountId === "stocks-isa")).toEqual(
      expect.arrayContaining([
        { accountId: "stocks-isa", date: "2024-06-01", balance: 12500 },
        { accountId: "stocks-isa", date: "2024-12-01", balance: 14000 },
      ]),
    );
    expect(next.capitalFlows).toEqual([
      { accountId: "stocks-isa", date: "2024-06-01", amount: 2500 },
      { accountId: "stocks-isa", date: "2024-12-01", amount: -500 },
    ]);
  });

  it("rejects the whole import when one row is after account closure", () => {
    const data = baseData();

    expect(() =>
      applyImportAccountHistory(data, {
        accountId: "old-pension",
        balances: [
          { date: "2022-01-01", value: 10000 },
          { date: "2024-01-01", value: 12000 },
        ],
        capitalFlows: [],
      }),
    ).toThrow(/closed/);
    expect(data).toEqual(baseData());
  });

  it("preserves last-row-wins upsert semantics within one bulk import", () => {
    const next = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [
        { date: "2024-06-01", value: 12500 },
        { date: "2024-06-01", value: 13000 },
      ],
      capitalFlows: [
        { date: "2024-06-01", value: 1000 },
        { date: "2024-06-01", value: 1500 },
      ],
    });

    expect(
      next.snapshots.filter(
        (snapshot) =>
          snapshot.accountId === "stocks-isa" && snapshot.date === "2024-06-01",
      ),
    ).toEqual([
      { accountId: "stocks-isa", date: "2024-06-01", balance: 13000 },
    ]);
    expect(next.capitalFlows).toEqual([
      { accountId: "stocks-isa", date: "2024-06-01", amount: 1500 },
    ]);
  });

  it("can replace one account's complete capital-flow series", () => {
    const imported = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-01-01", value: 100 }],
    });
    const withOtherAccount = applyImportAccountHistory(imported, {
      accountId: "savings",
      balances: [],
      capitalFlows: [{ date: "2024-01-01", value: 50 }],
    });

    const next = applyImportAccountHistory(withOtherAccount, {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-06-01", value: 250 }],
      replaceCapitalFlows: true,
    });

    expect(next.capitalFlows).toEqual([
      { accountId: "savings", date: "2024-01-01", amount: 50 },
      { accountId: "stocks-isa", date: "2024-06-01", amount: 250 },
    ]);
  });

  it("preserves capital flows during a balance-only replacement import", () => {
    const imported = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-01-01", value: 100 }],
      capitalFlowKind: "personalSaving",
    });

    const next = applyImportAccountHistory(imported, {
      accountId: "stocks-isa",
      balances: [{ date: "2024-06-01", value: 13_000 }],
      capitalFlows: [],
      capitalFlowKind: "personalSaving",
      replaceCapitalFlows: true,
    });

    expect(next.capitalFlows).toEqual(imported.capitalFlows);
    expect(next.snapshots).toContainEqual({
      accountId: "stocks-isa",
      date: "2024-06-01",
      balance: 13_000,
    });
  });

  it("keeps independently classified capital histories on the same date", () => {
    const personal = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-06-01", value: 400 }],
      capitalFlowKind: "personalSaving",
      replaceCapitalFlows: true,
    });
    const combined = applyImportAccountHistory(personal, {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-06-01", value: 200 }],
      capitalFlowKind: "external",
      replaceCapitalFlows: true,
    });

    expect(combined.capitalFlows).toEqual([
      {
        accountId: "stocks-isa",
        date: "2024-06-01",
        amount: 400,
        kind: "personalSaving",
      },
      {
        accountId: "stocks-isa",
        date: "2024-06-01",
        amount: 200,
        kind: "external",
      },
    ]);

    expect(
      applyDeleteCapitalFlow(combined, {
        accountId: "stocks-isa",
        date: "2024-06-01",
        kind: "external",
      }).capitalFlows,
    ).toEqual([
      {
        accountId: "stocks-isa",
        date: "2024-06-01",
        amount: 400,
        kind: "personalSaving",
      },
    ]);
  });

  it("deletes a capital-flow observation", () => {
    const imported = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-06-01", value: 500 }],
    });

    const next = applyDeleteCapitalFlow(imported, {
      accountId: "stocks-isa",
      date: "2024-06-01",
    });
    expect(next.capitalFlows).toEqual([]);
    expect(() =>
      applyDeleteCapitalFlow(next, {
        accountId: "stocks-isa",
        date: "2024-06-01",
      }),
    ).toThrow(/No deposit or withdrawal/);
    expect(() =>
      applyDeleteCapitalFlow(imported, {
        accountId: "stocks-isa",
        date: "2024-06-01",
        kind: "external",
      }),
    ).toThrow(/kind "external"/);
  });
});

describe("portfolio income settings", () => {
  it("replaces and sorts the complete income history", () => {
    const imported = applyImportIncomeHistory(baseData(), {
      income: [
        { date: "2025-02-28", amount: 4_200 },
        { date: "2025-01-31", amount: 4_100 },
      ],
    });

    expect(imported.incomeHistory).toEqual([
      { date: "2025-01-31", amount: 4_100, currency: "GBP" },
      { date: "2025-02-28", amount: 4_200, currency: "GBP" },
    ]);
    expect(applyClearIncomeHistory(imported).incomeHistory).toEqual([]);
  });

  it("rejects duplicate income dates and invalid withdrawal rates", () => {
    let duplicateError: unknown;
    try {
      applyImportIncomeHistory(baseData(), {
        income: [
          { date: "2025-01-31", amount: 4_100 },
          { date: "2025-01-31", amount: 4_200 },
        ],
      });
    } catch (error) {
      duplicateError = error;
    }
    expect(formatAssetTrackerError(duplicateError)).toBe(
      "Duplicate income record on 2025-01-31",
    );
    expect(() => applySetWithdrawalRate(baseData(), { rate: 0 })).toThrow(
      "Withdrawal rate must be positive",
    );
  });

  it("stores an editable withdrawal rate", () => {
    expect(
      applySetWithdrawalRate(baseData(), { rate: 0.035 }).settings
        .withdrawalRate,
    ).toBe(0.035);
  });
});

describe("formatAssetTrackerError", () => {
  it("surfaces safe imported-data validation messages", () => {
    expect(
      formatAssetTrackerError(
        new AssetTrackerDataError("Imported account reference is invalid"),
      ),
    ).toBe("Imported account reference is invalid");
  });

  it("does not expose unexpected internal error messages", () => {
    expect(formatAssetTrackerError(new Error("internal storage detail"))).toBe(
      "Something went wrong",
    );
  });
});

describe("applyRecordTransfer", () => {
  it("decreases the source and increases the destination", () => {
    const next = applyRecordTransfer(baseData(), {
      date: "2024-07-01",
      fromAccountId: "savings",
      toAccountId: "stocks-isa",
      amount: 1000,
    });

    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-07-01",
      balance: 4000,
    });
    expect(next.snapshots).toContainEqual({
      accountId: "stocks-isa",
      date: "2024-07-01",
      balance: 13000,
    });
    expect(next.transfers).toHaveLength(1);
    expect(next.transfers[0]).toMatchObject({
      fromAccountId: "savings",
      toAccountId: "stocks-isa",
      amount: 1000,
    });
  });

  it("supports external income with no source account", () => {
    const next = applyRecordTransfer(baseData(), {
      date: "2024-07-01",
      toAccountId: "savings",
      amount: 250,
    });

    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-07-01",
      balance: 5250,
    });
  });

  it("pays down a debt balance towards zero", () => {
    const next = applyRecordTransfer(baseData(), {
      date: "2024-07-01",
      fromAccountId: "savings",
      toAccountId: "credit-card",
      amount: 800,
    });

    expect(next.snapshots).toContainEqual({
      accountId: "credit-card",
      date: "2024-07-01",
      balance: 0,
    });
  });

  it("records both native amounts for a cross-currency transfer", () => {
    const data = baseData();
    data.accounts.push({
      id: "usd-cash",
      name: "USD cash",
      provider: "Bank",
      currency: "USD",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });
    data.snapshots.push({
      accountId: "usd-cash",
      date: "2024-06-01",
      balance: 0,
    });

    const next = applyRecordTransfer(data, {
      date: "2024-07-01",
      fromAccountId: "savings",
      toAccountId: "usd-cash",
      amount: 800,
      receivedAmount: 1_000,
      feeAmount: 10,
      conversionProvider: "Low-cost broker",
    });

    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-07-01",
      balance: 4_190,
    });
    expect(next.snapshots).toContainEqual({
      accountId: "usd-cash",
      date: "2024-07-01",
      balance: 1_000,
    });
    expect(next.transfers[0]).toMatchObject({
      amount: 800,
      fromAmount: 800,
      toAmount: 1_000,
      feeAmount: 10,
      conversionProvider: "Low-cost broker",
    });
  });

  it("requires the received amount when currencies differ", () => {
    const data = baseData();
    data.accounts.push({
      id: "usd-cash",
      name: "USD cash",
      provider: "Bank",
      currency: "USD",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });

    expect(() =>
      applyRecordTransfer(data, {
        date: "2024-07-01",
        fromAccountId: "savings",
        toAccountId: "usd-cash",
        amount: 800,
      }),
    ).toThrow(/amount received/);
  });

  it.each([
    {
      label: "same-currency",
      input: {
        fromAccountId: "savings",
        toAccountId: "stocks-isa",
      },
    },
    { label: "external", input: { toAccountId: "savings" } },
  ])("rejects a received amount for a $label transfer", ({ input }) => {
    expect(() =>
      applyRecordTransfer(baseData(), {
        date: "2024-07-01",
        amount: 100,
        receivedAmount: 150,
        ...input,
      }),
    ).toThrow(/only applies to a cross-currency transfer/);
  });

  it("rejects a transfer with neither side", () => {
    expect(() =>
      applyRecordTransfer(baseData(), { date: "2024-07-01", amount: 100 }),
    ).toThrow(/source or a destination/);
  });

  it("rejects a transfer into a closed account", () => {
    expect(() =>
      applyRecordTransfer(baseData(), {
        date: "2024-07-01",
        toAccountId: "old-pension",
        amount: 100,
      }),
    ).toThrow(/closed/);
  });
});

describe("flowOccurrenceDates", () => {
  const monthly = {
    id: "f",
    name: "Monthly",
    toAccountId: "savings",
    amount: 100,
    currency: "GBP" as const,
    frequency: "monthly" as const,
    startDate: "2024-01-15",
  };

  it("lists each due date through the cutoff", () => {
    expect(flowOccurrenceDates(monthly, "2024-04-01")).toEqual([
      "2024-01-15",
      "2024-02-15",
      "2024-03-15",
    ]);
  });

  it("honours an end date", () => {
    expect(
      flowOccurrenceDates({ ...monthly, endDate: "2024-02-20" }, "2024-06-01"),
    ).toEqual(["2024-01-15", "2024-02-15"]);
  });

  it("only returns occurrences after a given date", () => {
    expect(flowOccurrenceDates(monthly, "2024-05-01", "2024-02-15")).toEqual([
      "2024-03-15",
      "2024-04-15",
    ]);
  });

  it("steps weekly", () => {
    expect(
      flowOccurrenceDates(
        { ...monthly, frequency: "weekly", startDate: "2024-01-01" },
        "2024-01-22",
      ),
    ).toEqual(["2024-01-01", "2024-01-08", "2024-01-15", "2024-01-22"]);
  });
});

describe("applyMaterializeFlow", () => {
  function withSalaryFlow(): AssetTrackerData {
    return applyAddRecurringFlow(baseData(), {
      name: "Salary",
      toAccountId: "savings",
      amount: 1000,
      frequency: "monthly",
      startDate: "2024-06-01",
    });
  }

  it("turns a flow's due payments into real transfers and balances", () => {
    const next = applyMaterializeFlow(withSalaryFlow(), {
      flowId: "salary",
      throughDate: "2024-08-15",
    });

    const salaryTransfers = next.transfers.filter((t) => t.flowId === "salary");
    expect(salaryTransfers.map((t) => t.date)).toEqual([
      "2024-06-01",
      "2024-07-01",
      "2024-08-01",
    ]);
    // Savings started at 5,000 (2024-06-01); three £1,000 credits land
    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-08-01",
      balance: 8000,
    });
  });

  it("only tops up newly-due periods when re-run", () => {
    const once = applyMaterializeFlow(withSalaryFlow(), {
      flowId: "salary",
      throughDate: "2024-07-15",
    });
    const twice = applyMaterializeFlow(once, {
      flowId: "salary",
      throughDate: "2024-09-15",
    });

    const dates = twice.transfers
      .filter((t) => t.flowId === "salary")
      .map((t) => t.date);
    // No duplicates for June/July, and August/September added
    expect(dates).toEqual([
      "2024-06-01",
      "2024-07-01",
      "2024-08-01",
      "2024-09-01",
    ]);
  });

  it("pays a formula debt down and stops once it's cleared", () => {
    let data = applyAddRecurringFlow(baseData(), {
      name: "Card payment",
      fromAccountId: "savings",
      toAccountId: "credit-card",
      formula: { kind: "minimumPayment", percentOfBalance: 0.5, floor: 100 },
      frequency: "monthly",
      startDate: "2024-07-01",
    });
    // Card owes 800 at 2024-06-01
    data = applyMaterializeFlow(data, {
      flowId: "card-payment",
      throughDate: "2025-07-01",
    });

    const card = data.snapshots
      .filter((s) => s.accountId === "credit-card")
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1);
    // Debt is fully cleared, never overpaid past zero
    expect(card?.balance).toBe(0);
  });

  it("rejects an unknown flow", () => {
    expect(() =>
      applyMaterializeFlow(baseData(), {
        flowId: "ghost",
        throughDate: "2024-12-01",
      }),
    ).toThrow(/No recurring flow/);
  });
});

describe("applyCloseAccount", () => {
  it("sets closedAt and records a final zero balance", () => {
    const next = applyCloseAccount(baseData(), {
      accountId: "stocks-isa",
      closedAt: "2025-01-01",
    });

    const account = next.accounts.find((a) => a.id === "stocks-isa");
    expect(account?.closedAt).toBe("2025-01-01");
    expect(next.snapshots).toContainEqual({
      accountId: "stocks-isa",
      date: "2025-01-01",
      balance: 0,
    });
  });

  it("rejects closing an already closed account", () => {
    expect(() =>
      applyCloseAccount(baseData(), {
        accountId: "old-pension",
        closedAt: "2025-01-01",
      }),
    ).toThrow(/already closed/);
  });

  it("transfers the remaining balance before closing", () => {
    const next = applyCloseAccount(baseData(), {
      accountId: "savings",
      closedAt: "2025-01-01",
      transferToAccountId: "stocks-isa",
    });

    const savings = next.accounts.find((a) => a.id === "savings");
    expect(savings?.closedAt).toBe("2025-01-01");
    // Savings ends at zero, ISA receives the £5,000
    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2025-01-01",
      balance: 0,
    });
    expect(next.snapshots).toContainEqual({
      accountId: "stocks-isa",
      date: "2025-01-01",
      balance: 17000,
    });
    expect(next.transfers).toHaveLength(1);
  });

  it("rejects transferring the balance to the account being closed", () => {
    expect(() =>
      applyCloseAccount(baseData(), {
        accountId: "savings",
        closedAt: "2025-01-01",
        transferToAccountId: "savings",
      }),
    ).toThrow();
  });

  it("rejects closing before a later recorded balance", () => {
    // savings has a snapshot on 2024-06-01; closing earlier would strand it
    expect(() =>
      applyCloseAccount(baseData(), {
        accountId: "savings",
        closedAt: "2024-01-01",
      }),
    ).toThrow(/recorded after/);
  });

  it("rejects closing an account that funds planned spending", () => {
    const data = applyAddPlannedExpenditure(baseData(), {
      name: "New car",
      amount: 20_000,
      date: "2099-06-01",
      fromAccountId: "savings",
    });

    expect(() =>
      applyCloseAccount(data, {
        accountId: "savings",
        closedAt: "2025-01-01",
      }),
    ).toThrow(/funds a future cash flow/);
  });

  it("does not overwrite a balance already recorded on the close date", () => {
    // User logs £5,000 on 2024-06-01, then closes that same day
    const next = applyCloseAccount(baseData(), {
      accountId: "savings",
      closedAt: "2024-06-01",
    });

    const account = next.accounts.find((a) => a.id === "savings");
    expect(account?.closedAt).toBe("2024-06-01");
    // The recorded £5,000 survives rather than being clobbered with £0
    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-06-01",
      balance: 5000,
    });
  });
});

describe("applyAddRecurringFlow / applyDeleteRecurringFlow", () => {
  it("rejects a whitespace-only flow name", () => {
    expect(() =>
      applyAddRecurringFlow(baseData(), {
        name: "   ",
        toAccountId: "savings",
        amount: 3_000,
        frequency: "monthly",
        startDate: "2024-07-01",
      }),
    ).toThrow(/Give the flow a name/);
  });

  it("adds a fixed flow with a slugified ID", () => {
    const next = applyAddRecurringFlow(baseData(), {
      name: "ISA contribution",
      fromAccountId: "savings",
      toAccountId: "stocks-isa",
      amount: 500,
      frequency: "monthly",
      startDate: "2024-07-01",
    });

    expect(next.recurringFlows).toHaveLength(1);
    expect(next.recurringFlows[0]).toMatchObject({
      id: "isa-contribution",
      amount: 500,
      frequency: "monthly",
    });
  });

  it("requires and materializes an explicit cross-currency conversion", () => {
    const data = baseData();
    data.accounts.push({
      id: "usd-cash",
      name: "USD cash",
      provider: "Bank",
      currency: "USD",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2024-01-01",
    });
    data.snapshots.push({
      accountId: "usd-cash",
      date: "2024-06-01",
      balance: 0,
    });

    expect(() =>
      applyAddRecurringFlow(data, {
        name: "Fund USD account",
        fromAccountId: "savings",
        toAccountId: "usd-cash",
        amount: 800,
        frequency: "monthly",
        startDate: "2024-07-01",
      }),
    ).toThrow(/expected amount received/);

    const withFlow = applyAddRecurringFlow(data, {
      name: "Fund USD account",
      fromAccountId: "savings",
      toAccountId: "usd-cash",
      amount: 800,
      frequency: "monthly",
      startDate: "2024-07-01",
      conversion: {
        received: { amount: 1_000, currency: "USD" },
        fee: { amount: 10, currency: "GBP" },
        provider: "Low-cost broker",
      },
    });
    const next = applyMaterializeFlow(withFlow, {
      flowId: "fund-usd-account",
      throughDate: "2024-07-01",
    });

    expect(next.recurringFlows[0]).toMatchObject({
      currency: "GBP",
      conversion: {
        received: { amount: 1_000, currency: "USD" },
        fee: { amount: 10, currency: "GBP" },
        provider: "Low-cost broker",
      },
    });
    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-07-01",
      balance: 4_190,
    });
    expect(next.snapshots).toContainEqual({
      accountId: "usd-cash",
      date: "2024-07-01",
      balance: 1_000,
    });
    expect(next.transfers[0]).toMatchObject({
      fromAmount: 800,
      toAmount: 1_000,
      feeAmount: 10,
      conversionProvider: "Low-cost broker",
    });
  });

  it("preserves compensation classification on an external income flow", () => {
    const next = applyAddRecurringFlow(baseData(), {
      name: "Employer pension",
      toAccountId: "stocks-isa",
      amount: 375,
      compensationKind: "employerPension",
      frequency: "monthly",
      startDate: "2024-07-01",
    });

    expect(next.recurringFlows[0]?.compensationKind).toBe("employerPension");
  });

  it("rejects a conversion without a destination account", () => {
    expect(() =>
      applyAddRecurringFlow(baseData(), {
        name: "Converted spending",
        fromAccountId: "savings",
        amount: 100,
        conversion: {
          received: { amount: 125, currency: "USD" },
          provider: "Broker",
        },
        frequency: "monthly",
        startDate: "2024-07-01",
      }),
    ).toThrow(/needs a destination account/);
  });

  it("preserves gross pay on a take-home income flow", () => {
    const next = applyAddRecurringFlow(baseData(), {
      name: "Take-home salary",
      toAccountId: "savings",
      amount: 3_000,
      grossAmount: 5_000,
      compensationKind: "takeHomeIncome",
      frequency: "monthly",
      startDate: "2024-07-01",
    });

    expect(next.recurringFlows[0]?.grossAmount).toBe(5_000);
  });

  it("rejects compensation classified as an internal transfer", () => {
    expect(() =>
      applyAddRecurringFlow(baseData(), {
        name: "Misclassified pension",
        fromAccountId: "savings",
        toAccountId: "stocks-isa",
        amount: 500,
        compensationKind: "employeePension",
        frequency: "monthly",
        startDate: "2024-07-01",
      }),
    ).toThrow(/entering an account from outside/);
  });

  it("adds a minimum payment formula flow", () => {
    const next = applyAddRecurringFlow(baseData(), {
      name: "Card minimum payment",
      fromAccountId: "savings",
      toAccountId: "credit-card",
      formula: { kind: "minimumPayment", percentOfBalance: 0.025, floor: 25 },
      frequency: "monthly",
      startDate: "2024-07-01",
    });

    expect(next.recurringFlows[0]?.formula).toEqual({
      kind: "minimumPayment",
      percentOfBalance: 0.025,
      floor: 25,
    });
  });

  it("rejects a flow with neither amount nor formula", () => {
    expect(() =>
      applyAddRecurringFlow(baseData(), {
        name: "Mystery flow",
        toAccountId: "savings",
        frequency: "monthly",
      }),
    ).toThrow(/amount or a formula/);
  });

  it("deletes a flow and rejects unknown IDs", () => {
    const withFlow = applyAddRecurringFlow(baseData(), {
      name: "Salary",
      toAccountId: "savings",
      amount: 3000,
      frequency: "monthly",
    });

    const next = applyDeleteRecurringFlow(withFlow, { id: "salary" });
    expect(next.recurringFlows).toHaveLength(0);
    expect(() => applyDeleteRecurringFlow(next, { id: "salary" })).toThrow(
      /No recurring flow/,
    );
  });
});

describe("planned expenditures", () => {
  it("adds and removes a dated expenditure", () => {
    const added = applyAddPlannedExpenditure(baseData(), {
      name: "Kitchen repair",
      amount: 4_500,
      date: "2099-06-01",
      fromAccountId: "savings",
    });

    expect(added.plannedExpenditures[0]).toMatchObject({
      id: "kitchen-repair",
      amount: 4_500,
      fromAccountId: "savings",
    });
    const removed = applyDeletePlannedExpenditure(added, {
      id: "kitchen-repair",
    });
    expect(removed.plannedExpenditures).toEqual([]);
  });

  it("rejects spending from an unknown account", () => {
    expect(() =>
      applyAddPlannedExpenditure(baseData(), {
        name: "Car",
        amount: 20_000,
        date: "2099-06-01",
        fromAccountId: "missing",
      }),
    ).toThrow(/Account not found/);
  });

  it("rejects spending directly from an illiquid account", () => {
    const data = baseData();
    const isa = data.accounts.find((account) => account.id === "stocks-isa");
    if (isa) isa.liquidity = "illiquid";
    try {
      applyAddPlannedExpenditure(data, {
        name: "Car",
        amount: 20_000,
        date: "2099-06-01",
        fromAccountId: "stocks-isa",
      });
      throw new Error("Expected planned expenditure validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(AssetTrackerCommandError);
      expect(formatAssetTrackerError(error)).toBe(
        "Planned expenditure must come from cash or a liquid investment",
      );
    }
  });

  it("rejects spending from an account that is already closed", () => {
    expect(() =>
      applyAddPlannedExpenditure(baseData(), {
        name: "Car",
        amount: 20_000,
        date: "2023-01-01",
        fromAccountId: "old-pension",
      }),
    ).toThrow("Planned expenditure must come from an open account");
  });

  it("rejects expenditure dates that have already passed", () => {
    try {
      applyAddPlannedExpenditure(baseData(), {
        name: "Old plan",
        amount: 100,
        date: "2000-01-01",
        fromAccountId: "savings",
      });
      throw new Error("Expected planned expenditure validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(AssetTrackerCommandError);
      expect(formatAssetTrackerError(error)).toBe(
        "Planned expenditure must have a future date",
      );
    }
  });
});

describe("applySetNetWorthTarget", () => {
  it("sets and clears the target while preserving other settings", () => {
    const withTarget = applySetNetWorthTarget(baseData(), { target: 500000 });
    expect(withTarget.settings.targetNetWorth).toEqual({
      amount: 500000,
      currency: "GBP",
    });
    expect(withTarget.settings.targetNetWorthIsReal).toBe(false);
    expect(withTarget.settings.expectedAnnualInflation).toBe(0.025);

    const cleared = applySetNetWorthTarget(withTarget, { target: null });
    expect(cleared.settings.targetNetWorth).toBeUndefined();
    expect(cleared.settings.targetNetWorthIsReal).toBeUndefined();
  });

  it("records that a target is in today's money", () => {
    const next = applySetNetWorthTarget(baseData(), {
      target: 500000,
      inTodaysMoney: true,
    });

    expect(next.settings.targetNetWorth).toEqual({
      amount: 500000,
      currency: "GBP",
    });
    expect(next.settings.targetNetWorthIsReal).toBe(true);
  });

  it("records the base currency with the target", () => {
    const data = baseData();
    data.settings.baseCurrency = "USD";

    const next = applySetNetWorthTarget(data, { target: 600_000 });

    expect(next.settings.targetNetWorth).toEqual({
      amount: 600_000,
      currency: "USD",
    });
  });

  it("rejects a non-positive target", () => {
    expect(() =>
      applySetNetWorthTarget(baseData(), { target: -100 }),
    ).toThrow();
  });
});

describe("applySetExpectedReturn", () => {
  it("records a rate change effective from a date", () => {
    const next = applySetExpectedReturn(baseData(), {
      accountId: "savings",
      rate: 0.05,
      effectiveFrom: "2024-08-01",
    });

    const savings = next.accounts.find((a) => a.id === "savings");
    expect(savings?.expectedReturnChanges).toEqual([
      { date: "2024-08-01", rate: 0.05 },
    ]);
    // The base rate is untouched — history before the change still uses it
    expect(savings?.expectedAnnualReturn).toBe(0.04);
  });

  it("replaces a change on the same date and keeps changes sorted", () => {
    let data = applySetExpectedReturn(baseData(), {
      accountId: "savings",
      rate: 0.05,
      effectiveFrom: "2024-08-01",
    });
    data = applySetExpectedReturn(data, {
      accountId: "savings",
      rate: 0.03,
      effectiveFrom: "2024-02-01",
    });
    data = applySetExpectedReturn(data, {
      accountId: "savings",
      rate: 0.045,
      effectiveFrom: "2024-08-01",
    });

    const savings = data.accounts.find((a) => a.id === "savings");
    expect(savings?.expectedReturnChanges).toEqual([
      { date: "2024-02-01", rate: 0.03 },
      { date: "2024-08-01", rate: 0.045 },
    ]);
  });
});

describe("applySetAccountLiquidity", () => {
  it("updates the access tier without changing the asset type", () => {
    const next = applySetAccountLiquidity(baseData(), {
      accountId: "stocks-isa",
      liquidity: "illiquid",
    });

    const account = next.accounts.find((item) => item.id === "stocks-isa");
    expect(account?.liquidity).toBe("illiquid");
    expect(account?.assetType).toBe("stocks");
  });

  it("rejects making an account illiquid while it funds planned spending", () => {
    const data = applyAddPlannedExpenditure(baseData(), {
      name: "New car",
      amount: 20_000,
      date: "2099-06-01",
      fromAccountId: "stocks-isa",
    });

    expect(() =>
      applySetAccountLiquidity(data, {
        accountId: "stocks-isa",
        liquidity: "illiquid",
      }),
    ).toThrow(/funds a future cash flow/);
  });
});

describe("future cash-flow planning", () => {
  it("captures a domain-neutral planning case and a staged commitment", () => {
    const withCase = applyCreatePlanningCase(baseData(), {
      name: "Summer plans",
      description: "A group of related choices",
      labels: ["shared", "shared"],
      targetDate: "2099-08-01",
    });
    const next = applyAddCommitment(
      withCase,
      {
        name: "Venue deposit",
        planningCaseId: "summer-plans",
        labels: ["priority"],
        currency: "GBP",
        counterparty: "Example supplier",
        changeability: "fixed",
        refundable: true,
        stages: [
          {
            name: "Deposit",
            fromAccountId: "savings",
            dueDate: "2099-03-01",
            amount: 1_000,
          },
          {
            name: "Balance",
            fromAccountId: "savings",
            dueDate: "2099-07-01",
            amount: 4_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    expect(withCase.planningCases).toEqual([
      expect.objectContaining({
        id: "summer-plans",
        name: "Summer plans",
        labels: ["shared"],
      }),
    ]);
    expect(next.futureCashFlows[0]).toMatchObject({
      id: "venue-deposit",
      kind: "commitment",
      planningCaseId: "summer-plans",
      status: "active",
      refundable: true,
      stages: [
        { id: "payment-1", amount: 1_000 },
        { id: "payment-2", amount: 4_000 },
      ],
    });
  });

  it("keeps a weighted decision out of the forecast until selected", () => {
    const commitment = applyAddCommitment(
      baseData(),
      {
        name: "Firm booking",
        labels: [],
        currency: "GBP",
        stages: [
          {
            fromAccountId: "savings",
            dueDate: "2099-03-01",
            amount: 1_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );
    const considering = applyAddCashFlowDecision(
      commitment,
      {
        name: "Optional upgrade",
        labels: ["optional"],
        currency: "GBP",
        importance: "Nice to have",
        confidence: 0.6,
        reversibility: "reversible",
        dependencyIds: ["firm-booking"],
        alternativeToIds: [],
        stages: [
          {
            fromAccountId: "savings",
            earliestDate: "2099-04-01",
            expectedDate: "2099-05-01",
            latestDate: "2099-06-01",
            minimumAmount: 500,
            expectedAmount: 750,
            maximumAmount: 1_200,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    expect(
      futureCashFlowForecastItems(considering.futureCashFlows),
    ).toHaveLength(1);
    const selected = applySetCashFlowDecisionStatus(considering, {
      id: "optional-upgrade",
      status: "selected",
    });
    expect(futureCashFlowForecastItems(selected.futureCashFlows)).toEqual([
      expect.objectContaining({
        futureCashFlowId: "firm-booking",
        amount: 1_000,
      }),
      expect.objectContaining({
        futureCashFlowId: "optional-upgrade",
        amount: 750,
      }),
    ]);
  });

  it("updates an itemised decision and preserves recorded payments", () => {
    const added = applyAddCashFlowDecision(
      baseData(),
      {
        name: "Wedding",
        labels: ["wedding"],
        currency: "GBP",
        stages: [
          {
            name: "Venue",
            fromAccountId: "savings",
            expectedDate: "2099-05-01",
            minimumAmount: 10_000,
            expectedAmount: 10_000,
            maximumAmount: 10_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );
    const paid = applyRecordActualCashFlow(
      added,
      {
        futureCashFlowId: "wedding",
        stageId: "cash-flow-1",
        date: TEST_AS_OF_DATE,
        amount: 500,
        direction: "payment",
      },
      TEST_AS_OF_DATE,
    );
    const selected = applySetCashFlowDecisionStatus(paid, {
      id: "wedding",
      status: "selected",
    });

    const updated = applyUpdateCashFlowDecision(
      selected,
      {
        id: "wedding",
        name: "Our wedding",
        labels: ["wedding"],
        currency: "GBP",
        stages: [
          {
            id: "cash-flow-1",
            name: "Venue",
            fromAccountId: "savings",
            expectedDate: "2099-06-01",
            minimumAmount: 12_000,
            expectedAmount: 12_000,
            maximumAmount: 12_000,
          },
          {
            name: "Suit",
            fromAccountId: "savings",
            expectedDate: "2099-06-01",
            minimumAmount: 1_000,
            expectedAmount: 1_000,
            maximumAmount: 1_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    expect(updated.futureCashFlows[0]).toMatchObject({
      id: "wedding",
      name: "Our wedding",
      status: "selected",
      stages: [
        {
          id: "cash-flow-1",
          name: "Venue",
          expectedAmount: 12_000,
          actuals: [expect.objectContaining({ amount: 500 })],
        },
        {
          id: "cash-flow-2",
          name: "Suit",
          expectedAmount: 1_000,
          actuals: [],
        },
      ],
    });
  });

  it("persists decision stage groups when later updates omit them", () => {
    const added = applyAddCashFlowDecision(
      baseData(),
      {
        name: "Wedding",
        labels: ["itemised-scenario"],
        currency: "GBP",
        groups: [
          {
            id: "venue",
            name: "Venue",
            status: "committed",
            unresolvedCosts: [{ id: "balance", name: "Remaining balance" }],
          },
        ],
        stages: [
          {
            name: "Deposit",
            groupId: "venue",
            fromAccountId: "savings",
            expectedDate: "2099-05-01",
            minimumAmount: 750,
            expectedAmount: 750,
            maximumAmount: 750,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    const updated = applyUpdateCashFlowDecision(
      added,
      {
        id: "wedding",
        name: "Wedding",
        labels: ["itemised-scenario"],
        currency: "GBP",
        stages: [
          {
            id: "cash-flow-1",
            name: "Deposit",
            groupId: "venue",
            fromAccountId: "savings",
            expectedDate: "2099-05-02",
            minimumAmount: 750,
            expectedAmount: 750,
            maximumAmount: 750,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    expect(updated.futureCashFlows[0]).toMatchObject({
      groups: [
        {
          id: "venue",
          name: "Venue",
          status: "committed",
          unresolvedCosts: [{ id: "balance", name: "Remaining balance" }],
        },
      ],
      stages: [{ groupId: "venue" }],
    });
  });

  it("rejects a decision stage that names a missing group", () => {
    expect(() =>
      applyAddCashFlowDecision(
        baseData(),
        {
          name: "Wedding",
          labels: ["itemised-scenario"],
          currency: "GBP",
          groups: [{ id: "venue", name: "Venue", status: "committed" }],
          stages: [
            {
              name: "Flowers",
              groupId: "flowers",
              fromAccountId: "savings",
              expectedDate: "2099-05-01",
              minimumAmount: 500,
              expectedAmount: 500,
              maximumAmount: 500,
            },
          ],
        },
        TEST_AS_OF_DATE,
      ),
    ).toThrow("No decision stage group found with ID flowers");
  });

  it("reserves retained stage IDs when inserting an earlier cost", () => {
    const added = applyAddCashFlowDecision(
      baseData(),
      {
        name: "Wedding",
        labels: ["itemised-scenario"],
        currency: "GBP",
        stages: [
          {
            name: "Venue",
            fromAccountId: "savings",
            expectedDate: "2099-05-01",
            minimumAmount: 10_000,
            expectedAmount: 10_000,
            maximumAmount: 10_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    const updated = applyUpdateCashFlowDecision(
      added,
      {
        id: "wedding",
        name: "Wedding",
        labels: ["itemised-scenario"],
        currency: "GBP",
        stages: [
          {
            name: "Deposit",
            fromAccountId: "savings",
            expectedDate: "2099-04-01",
            minimumAmount: 1_000,
            expectedAmount: 1_000,
            maximumAmount: 1_000,
          },
          {
            id: "cash-flow-1",
            name: "Venue",
            fromAccountId: "savings",
            expectedDate: "2099-05-01",
            minimumAmount: 10_000,
            expectedAmount: 10_000,
            maximumAmount: 10_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );

    expect(updated.futureCashFlows[0]?.stages.map(({ id }) => id)).toEqual([
      "cash-flow-1-2",
      "cash-flow-1",
    ]);
  });

  it("reduces remaining commitment value by payments and restores it with refunds", () => {
    const added = applyAddCommitment(
      baseData(),
      {
        name: "Refundable reservation",
        labels: [],
        currency: "GBP",
        refundable: true,
        stages: [
          {
            fromAccountId: "savings",
            dueDate: "2099-03-01",
            amount: 1_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );
    const paid = applyRecordActualCashFlow(
      added,
      {
        futureCashFlowId: "refundable-reservation",
        stageId: "payment-1",
        date: TEST_AS_OF_DATE,
        amount: 400,
        direction: "payment",
      },
      TEST_AS_OF_DATE,
    );
    const refunded = applyRecordActualCashFlow(
      paid,
      {
        futureCashFlowId: "refundable-reservation",
        stageId: "payment-1",
        date: TEST_AS_OF_DATE,
        amount: 100,
        direction: "refund",
      },
      TEST_AS_OF_DATE,
    );

    expect(futureCashFlowForecastItems(paid.futureCashFlows)[0]?.amount).toBe(
      600,
    );
    expect(() =>
      applyRecordActualCashFlow(
        paid,
        {
          futureCashFlowId: "refundable-reservation",
          stageId: "payment-1",
          date: TEST_AS_OF_DATE,
          amount: 401,
          direction: "refund",
        },
        TEST_AS_OF_DATE,
      ),
    ).toThrow(/refund cannot exceed/);
    expect(
      futureCashFlowForecastItems(refunded.futureCashFlows)[0]?.amount,
    ).toBe(700);
    expect(
      applySetCommitmentStatus(refunded, {
        id: "refundable-reservation",
        status: "cancelled",
      }).futureCashFlows[0],
    ).toMatchObject({ status: "cancelled" });
  });

  it("reconciles staged receipts and returned cash without double counting", () => {
    const added = applyAddCommitment(
      baseData(),
      {
        name: "Settlement proceeds",
        labels: ["redundancy"],
        currency: "GBP",
        stages: [
          {
            name: "Tax-free portion",
            direction: "receipt",
            toAccountId: "savings",
            dueDate: "2099-03-01",
            amount: 10_000,
            amountBreakdown: {
              grossAmount: 12_500,
              taxAmount: 2_000,
              feeAmount: 250,
              deductions: [{ label: "Benefits adjustment", amount: 250 }],
              netAmount: 10_000,
              sourceNotes: "Employer estimate",
              calculationLineage: ["settlement-v1", "tax-rules-2099"],
            },
          },
          {
            name: "Notice pay",
            direction: "receipt",
            toAccountId: "savings",
            dueDate: "2099-04-01",
            amount: 5_000,
          },
        ],
      },
      TEST_AS_OF_DATE,
    );
    const received = applyRecordActualCashFlow(
      added,
      {
        futureCashFlowId: "settlement-proceeds",
        stageId: "receipt-1",
        date: TEST_AS_OF_DATE,
        amount: 4_000,
        direction: "receipt",
      },
      TEST_AS_OF_DATE,
    );
    const returned = applyRecordActualCashFlow(
      received,
      {
        futureCashFlowId: "settlement-proceeds",
        stageId: "receipt-1",
        date: TEST_AS_OF_DATE,
        amount: 500,
        direction: "return",
      },
      TEST_AS_OF_DATE,
    );

    expect(futureCashFlowForecastItems(returned.futureCashFlows)).toEqual([
      expect.objectContaining({
        stageId: "receipt-1",
        direction: "receipt",
        toAccountId: "savings",
        amount: 6_500,
      }),
      expect.objectContaining({
        stageId: "receipt-2",
        direction: "receipt",
        amount: 5_000,
      }),
    ]);
    expect(returned.futureCashFlows[0]?.stages[0]).toMatchObject({
      amountBreakdown: {
        grossAmount: 12_500,
        taxAmount: 2_000,
        feeAmount: 250,
        netAmount: 10_000,
        sourceNotes: "Employer estimate",
        calculationLineage: ["settlement-v1", "tax-rules-2099"],
      },
    });
    expect(() =>
      applyRecordActualCashFlow(
        returned,
        {
          futureCashFlowId: "settlement-proceeds",
          stageId: "receipt-1",
          date: TEST_AS_OF_DATE,
          amount: 3_501,
          direction: "return",
        },
        TEST_AS_OF_DATE,
      ),
    ).toThrow(/return cannot exceed/);
  });
});

describe("forecast assumption sets", () => {
  it("selects only assumptions active in the current version and date", () => {
    const current = ForecastAssumptionSchema.parse({
      id: "current",
      name: "Current cost",
      kind: "expenditure",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      monthlyChange: { minimum: 100, expected: 150, maximum: 200 },
      ownership: { kind: "personal", memberId: "primary" },
      source: { kind: "manual" },
    });
    const expired = {
      ...current,
      id: "expired",
      endDate: "2025-12-31",
    };

    expect(
      activeForecastAssumptions(
        [
          {
            id: "baseline-v1",
            seriesId: "baseline",
            name: "Baseline",
            version: 1,
            status: "superseded",
            createdAt: "2025-01-01T12:00:00Z",
            assumptions: [{ ...current, id: "old-version" }],
          },
          {
            id: "baseline-v2",
            seriesId: "baseline",
            name: "Baseline",
            version: 2,
            status: "active",
            createdAt: "2026-01-01T12:00:00Z",
            assumptions: [current, expired],
          },
        ],
        "2026-12-31",
      ).map(({ id }) => id),
    ).toEqual(["current"]);
  });

  it("rejects inconsistent assumption dates, ranges, and sources", () => {
    const base = {
      id: "invalid",
      name: "Invalid",
      kind: "expenditure" as const,
      startDate: "2026-02-01",
      monthlyChange: { minimum: 100, expected: 80, maximum: 120 },
      ownership: { kind: "personal" as const, memberId: "primary" },
      source: { kind: "manual" as const },
    };

    expect(() => ForecastAssumptionSchema.parse(base)).toThrow(
      /minimum to expected to maximum/,
    );
    expect(() =>
      ForecastAssumptionSchema.parse({
        ...base,
        monthlyChange: { minimum: 100, expected: 100, maximum: 100 },
        endDate: "2026-01-01",
      }),
    ).toThrow(/cannot end before/);
    expect(() =>
      ForecastAssumptionSchema.parse({
        ...base,
        kind: "income",
        monthlyChange: { minimum: 100, expected: 100, maximum: 100 },
      }),
    ).toThrow(/destination account/);
    expect(() =>
      ForecastAssumptionSchema.parse({
        ...base,
        monthlyChange: { minimum: 100, expected: 100, maximum: 100 },
        source: { kind: "manual-take-home" },
      }),
    ).toThrow(/only an income source/);
  });

  it("captures owned manual and tax-derived changes without touching history", () => {
    const created = applyCreateForecastAssumptionSet(
      baseData(),
      { name: "Household baseline" },
      "2026-01-01T12:00:00Z",
    );
    const withIncome = applyAddForecastAssumption(created, {
      setId: "household-baseline-v1",
      name: "Reduced working hours",
      kind: "income",
      startDate: "2027-01-01",
      monthlyChange: { minimum: -800, expected: -600, maximum: -400 },
      currency: "GBP",
      confidence: 0.8,
      ownership: { kind: "personal", memberId: "primary" },
      accountId: "savings",
      source: { kind: "manual-take-home" },
      sourceNotes: "Estimate from current payslips",
    });
    const next = applyAddForecastAssumption(withIncome, {
      setId: "household-baseline-v1",
      name: "Tax-adjusted pay change",
      kind: "income",
      startDate: "2028-01-01",
      monthlyChange: { minimum: 300, expected: 350, maximum: 400 },
      currency: "GBP",
      ownership: { kind: "personal", memberId: "primary" },
      accountId: "savings",
      source: {
        kind: "tax-derived",
        taxYear: "2026-27",
        calculationVersion: "1",
        ruleDatasetVersion: "2026-10-01",
      },
    });

    expect(next.incomeHistory).toEqual(baseData().incomeHistory);
    expect(next.forecastAssumptionSets[0]).toMatchObject({
      id: "household-baseline-v1",
      version: 1,
      status: "active",
      assumptions: [
        expect.objectContaining({
          id: "reduced-working-hours",
          source: { kind: "manual-take-home" },
        }),
        expect.objectContaining({
          id: "tax-adjusted-pay-change",
          source: expect.objectContaining({ kind: "tax-derived" }),
        }),
      ],
    });
  });

  it("creates an immutable next version with the previous assumptions", () => {
    const created = applyCreateForecastAssumptionSet(
      baseData(),
      { name: "Household baseline" },
      "2026-01-01T12:00:00Z",
    );
    const versioned = applyVersionForecastAssumptionSet(
      created,
      { id: "household-baseline-v1" },
      "2026-02-01T12:00:00Z",
    );

    expect(versioned.forecastAssumptionSets).toMatchObject([
      { id: "household-baseline-v1", status: "superseded", version: 1 },
      {
        id: "household-baseline-v2",
        status: "active",
        version: 2,
        supersedesId: "household-baseline-v1",
      },
    ]);
    expect(() =>
      applyAddForecastAssumption(versioned, {
        setId: "household-baseline-v1",
        name: "Late edit",
        kind: "expenditure",
        startDate: "2027-01-01",
        monthlyChange: { minimum: 100, expected: 100, maximum: 100 },
        currency: "GBP",
        ownership: { kind: "personal", memberId: "primary" },
        source: { kind: "manual" },
      }),
    ).toThrow(/read-only/);
  });
});

describe("applyDeleteSnapshot", () => {
  it("removes the matching snapshot", () => {
    const next = applyDeleteSnapshot(baseData(), {
      accountId: "stocks-isa",
      date: "2024-06-01",
    });

    expect(next.snapshots).toHaveLength(4);
    expect(
      next.snapshots.find(
        (s) => s.accountId === "stocks-isa" && s.date === "2024-06-01",
      ),
    ).toBeUndefined();
  });

  it("rejects when no snapshot matches", () => {
    expect(() =>
      applyDeleteSnapshot(baseData(), {
        accountId: "stocks-isa",
        date: "1999-01-01",
      }),
    ).toThrow(/No balance recorded/);
  });
});

describe("applyClearAccountHistory", () => {
  it("clears only the selected account's balance history", () => {
    const data = baseData();
    const next = applyClearAccountHistory(data, {
      accountId: "stocks-isa",
      kind: "balances",
    });

    expect(next.accounts).toEqual(data.accounts);
    expect(next.snapshots.some((row) => row.accountId === "stocks-isa")).toBe(
      false,
    );
    expect(next.snapshots).toContainEqual({
      accountId: "savings",
      date: "2024-06-01",
      balance: 5000,
    });
  });

  it("clears only the selected account's deposit and withdrawal history", () => {
    const data = applyImportAccountHistory(baseData(), {
      accountId: "stocks-isa",
      balances: [],
      capitalFlows: [{ date: "2024-06-01", value: 500 }],
    });
    const otherAccount = applyImportAccountHistory(data, {
      accountId: "savings",
      balances: [],
      capitalFlows: [{ date: "2024-06-01", value: 100 }],
    });

    const next = applyClearAccountHistory(otherAccount, {
      accountId: "stocks-isa",
      kind: "capitalFlows",
    });

    expect(next.snapshots).toEqual(otherAccount.snapshots);
    expect(next.capitalFlows).toEqual([
      { accountId: "savings", date: "2024-06-01", amount: 100 },
    ]);
  });
});

describe("decision input invariants", () => {
  it("rejects amount and date ranges that cannot describe a coherent forecast", () => {
    expect(() =>
      applyAddCashFlowDecision(
        baseData(),
        {
          name: "Incoherent decision",
          currency: "GBP",
          stages: [
            {
              fromAccountId: "savings",
              earliestDate: "2099-06-01",
              expectedDate: "2099-05-01",
              latestDate: "2099-04-01",
              minimumAmount: 2_000,
              expectedAmount: 1_500,
              maximumAmount: 1_000,
            },
          ],
        },
        TEST_AS_OF_DATE,
      ),
    ).toThrow(/Decision amounts must run from minimum to expected to maximum/);
  });

  it("rejects duplicate stage group identities", () => {
    expect(() =>
      applyAddCashFlowDecision(
        baseData(),
        {
          name: "Grouped decision",
          currency: "GBP",
          groups: [
            { id: "venue", name: "Venue", status: "considering" },
            {
              id: "venue",
              name: "Venue alternative",
              status: "considering",
            },
          ],
          stages: [
            {
              groupId: "venue",
              fromAccountId: "savings",
              expectedDate: "2099-05-01",
              minimumAmount: 1_000,
              expectedAmount: 1_000,
              maximumAmount: 1_000,
            },
          ],
        },
        TEST_AS_OF_DATE,
      ),
    ).toThrow(/Decision stage group IDs must be unique/);
  });
});

describe("forecast assumption deletion", () => {
  it("deletes only an assumption from the active version", () => {
    const created = applyCreateForecastAssumptionSet(
      baseData(),
      { name: "Household baseline" },
      "2026-01-01T12:00:00Z",
    );
    const withAssumption = applyAddForecastAssumption(created, {
      setId: "household-baseline-v1",
      name: "Reduced working hours",
      kind: "income",
      startDate: "2027-01-01",
      monthlyChange: { minimum: -500, expected: -400, maximum: -300 },
      currency: "GBP",
      ownership: { kind: "personal", memberId: "primary" },
      accountId: "savings",
      source: { kind: "manual-take-home" },
    });

    const deleted = applyDeleteForecastAssumption(withAssumption, {
      setId: "household-baseline-v1",
      assumptionId: "reduced-working-hours",
    });

    expect(deleted.forecastAssumptionSets[0]?.assumptions).toEqual([]);
    expect(withAssumption.forecastAssumptionSets[0]?.assumptions).toHaveLength(
      1,
    );
    expect(() =>
      applyDeleteForecastAssumption(deleted, {
        setId: "household-baseline-v1",
        assumptionId: "missing-assumption",
      }),
    ).toThrow(/No forecast assumption found/);
  });

  it("keeps superseded versions immutable", () => {
    const created = applyCreateForecastAssumptionSet(
      baseData(),
      { name: "Household baseline" },
      "2026-01-01T12:00:00Z",
    );
    const withAssumption = applyAddForecastAssumption(created, {
      setId: "household-baseline-v1",
      name: "Reduced working hours",
      kind: "income",
      startDate: "2027-01-01",
      monthlyChange: { minimum: -500, expected: -400, maximum: -300 },
      currency: "GBP",
      ownership: { kind: "personal", memberId: "primary" },
      accountId: "savings",
      source: { kind: "manual-take-home" },
    });
    const versioned = applyVersionForecastAssumptionSet(
      withAssumption,
      { id: "household-baseline-v1" },
      "2026-02-01T12:00:00Z",
    );

    expect(() =>
      applyDeleteForecastAssumption(versioned, {
        setId: "household-baseline-v1",
        assumptionId: "reduced-working-hours",
      }),
    ).toThrow(/Superseded assumption sets are read-only/);
  });
});

describe("settings commands", () => {
  it("updates planning assumptions without rewriting account currencies", () => {
    const original = baseData();
    const inflation = applySetInflation(original, { rate: 0.035 });
    const converted = applySetBaseCurrency(inflation, { currency: "EUR" });

    expect(converted.settings.expectedAnnualInflation).toBe(0.035);
    expect(converted.settings.baseCurrency).toBe("EUR");
    expect(converted.accounts.map(({ currency }) => currency)).toEqual(
      original.accounts.map(({ currency }) => currency),
    );
    expect(original.settings).toMatchObject({
      expectedAnnualInflation: 0.025,
      baseCurrency: "GBP",
    });
  });
});

describe("applySaveMortgageScenario", () => {
  const assumptions = {
    purchasePrice: 400_000,
    availableFunds: 120_000,
    depositAmount: 80_000,
    initialAnnualRate: 0.04,
    termMonths: 300,
    repaymentType: "repayment" as const,
    firstPaymentDate: "2026-02-01",
    fixedPeriodEnd: "2031-01-01",
    followOnAnnualRate: 0.05,
    refinanceFee: 999,
    purchaseFees: 1_500,
    taxes: 7_500,
    transactionCosts: 2_000,
    monthlyOverpayment: 100,
    overpaymentAllowance: 32_000,
    overpaymentChargeRate: 0.01,
  };

  it("round-trips duplicate maximum-length names and rejects longer ones at entry", () => {
    const name = "a".repeat(4_000);
    const input = {
      name: ` ${name} `,
      assumptions,
      source: {},
      recordDecision: true,
    };
    const first = applySaveMortgageScenario(baseData(), input, TEST_AS_OF_DATE);
    const second = applySaveMortgageScenario(first, input, TEST_AS_OF_DATE);
    const saved = AssetTrackerDataSchema.parse(
      JSON.parse(JSON.stringify(second)),
    );
    const scenarios = saved.mortgageScenarios ?? [];
    expect(scenarios.map((scenario) => scenario.name)).toEqual([name, name]);
    expect(new Set(scenarios.map((scenario) => scenario.id)).size).toBe(2);
    expect(saved.decisionRecords?.map((decision) => decision.id)).toEqual(
      scenarios.map((scenario) => scenario.decisionRecordId),
    );
    expect(() =>
      applySaveMortgageScenario(
        first,
        { ...input, name: name + "a" },
        TEST_AS_OF_DATE,
      ),
    ).toThrow(/4000/);
  });

  it("links a recorded decision to each uniquely named scenario", () => {
    const first = applySaveMortgageScenario(
      baseData(),
      {
        name: "Home purchase",
        assumptions,
        source: {},
        recordDecision: true,
      },
      "2026-01-01",
    );
    const second = applySaveMortgageScenario(
      first,
      {
        name: "Home purchase",
        assumptions,
        source: {},
        recordDecision: true,
      },
      "2026-01-02",
    );

    expect(second.mortgageScenarios).toMatchObject([
      {
        id: "home-purchase",
        decisionRecordId: "home-purchase-decision",
      },
      {
        id: "home-purchase-2",
        decisionRecordId: "home-purchase-2-decision",
      },
    ]);
    expect(second.decisionRecords).toMatchObject([
      { id: "home-purchase-decision", scenarioId: "home-purchase" },
      { id: "home-purchase-2-decision", scenarioId: "home-purchase-2" },
    ]);
  });

  it("rejects scenario sources that are no longer in the portfolio", () => {
    expect(() =>
      applySaveMortgageScenario(
        baseData(),
        {
          name: "Stale source",
          assumptions,
          source: { mortgageAccountId: "missing-mortgage" },
          recordDecision: false,
        },
        "2026-01-01",
      ),
    ).toThrow(/Account not found: missing-mortgage/);
  });
});
