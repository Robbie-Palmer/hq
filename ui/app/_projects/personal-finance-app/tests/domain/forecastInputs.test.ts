import { describe, expect, it } from "vitest";
import {
  AddRecurringFlowInputSchema,
  AssetTrackerDataSchema,
  applyAddForecastAssumption,
  applyAddRecurringFlow,
  applyCreateAccount,
  applyCreateForecastAssumptionSet,
  applyDeleteRecurringFlow,
  applySaveSpendingBaseline,
  applyVersionForecastAssumptionSet,
  createAssetTrackerBackup,
  ForecastAssumptionSetSchema,
  monthlyAmount,
  parseAssetTrackerBackup,
  RecurringFlowSchema,
} from "@/app/_projects/personal-finance-app/domain";

const today = "2026-06-01";
const accepted = "2026-06-01T12:00:00Z";
const ownership = { kind: "personal", memberId: "primary" } as const;
const assumption = {
  setId: "plan-v1",
  name: "Bills",
  kind: "expenditure",
  monthlyChange: { minimum: 10, expected: 20, maximum: 30 },
  startDate: today,
  ownership,
  source: { kind: "manual" },
} as const;
const baseline = {
  effectiveDate: today,
  annualEssentialSpending: 12000,
  annualDiscretionarySpending: 0,
  annualDebtCashFlow: 0,
  ownership,
  source: { kind: "manual" },
} as const;
const payment = {
  name: "Rent",
  fromAccountId: "cash",
  amount: 400,
  frequency: "monthly",
} as const;

function household(accountId = "cash") {
  return AssetTrackerDataSchema.parse({
    accounts: [
      {
        id: accountId,
        name: "Cash",
        assetType: "cash",
        provider: "Bank",
        currency: "GBP",
        expectedAnnualReturn: 0,
        createdAt: "2026-01-01",
      },
    ],
    snapshots: [],
  });
}

function firstRow<T>(rows: readonly T[] | undefined) {
  const row = rows?.[0];
  if (!row) throw new Error("Expected a stored record");
  return row;
}

function plan(accountId = "cash") {
  return applyCreateForecastAssumptionSet(
    household(accountId),
    { name: "Plan" },
    accepted,
  );
}

describe("forecast inputs", () => {
  it("provides stable identifiers when the name does not produce a slug", () => {
    const created = applyCreateForecastAssumptionSet(
      household(),
      { name: "家" },
      accepted,
    );
    const saved = applyAddForecastAssumption(created, {
      ...assumption,
      name: "水",
      setId: "forecast-assumptions-v1",
    });
    expect(firstRow(saved.forecastAssumptionSets).assumptions).toMatchObject([
      { id: "assumption", name: "水" },
    ]);
    const copy = applyVersionForecastAssumptionSet(
      saved,
      { id: "forecast-assumptions-v1" },
      accepted,
    );
    expect(copy.forecastAssumptionSets[1]?.assumptions).toMatchObject([
      { id: "assumption-v2", name: "水" },
    ]);
  });

  it("keeps maximum-length names and distinct IDs across copies and versions", () => {
    const name = "#".repeat(4000);
    const first = applyCreateForecastAssumptionSet(
      household(),
      { name },
      accepted,
    );
    const second = applyCreateForecastAssumptionSet(first, { name }, accepted);
    const setId = firstRow(second.forecastAssumptionSets).id;
    const one = applyAddForecastAssumption(second, {
      ...assumption,
      name,
      setId,
    });
    const two = applyAddForecastAssumption(one, { ...assumption, name, setId });
    const copy = applyVersionForecastAssumptionSet(
      two,
      { id: setId },
      accepted,
    );
    const sets = copy.forecastAssumptionSets.map((set) =>
      ForecastAssumptionSetSchema.parse(set),
    );
    expect(new Set(sets.map((set) => set.id)).size).toBe(3);
    const rows = sets.flatMap((set) => set.assumptions);
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
    expect(
      rows.every((row) => row.name === name && row.id.length <= 4000),
    ).toBe(true);
    expect(
      parseAssetTrackerBackup(createAssetTrackerBackup(copy)).data
        .forecastAssumptionSets,
    ).toEqual(sets);
  });

  it("continues a long legacy series without losing its version history", () => {
    const backup = createAssetTrackerBackup(plan());
    const seriesId = "a".repeat(4001);
    const id = seriesId + "-v1";
    const name = "Legacy " + seriesId;
    Object.assign(firstRow(backup.data.forecastAssumptionSets), {
      seriesId,
      id,
      name,
    });
    const restored = parseAssetTrackerBackup(backup).data;
    const added = applyAddForecastAssumption(restored, {
      ...assumption,
      setId: id,
    });
    const next = applyVersionForecastAssumptionSet(added, { id }, accepted);
    const successor = firstRow(next.forecastAssumptionSets.slice(1));
    expect(successor.id.length).toBeLessThanOrEqual(4000);
    const updated = applyAddForecastAssumption(next, {
      ...assumption,
      setId: successor.id,
    });
    const saved = parseAssetTrackerBackup(
      createAssetTrackerBackup(updated),
    ).data;
    expect(saved.forecastAssumptionSets).toMatchObject([
      {
        id,
        seriesId,
        name,
        status: "superseded",
        assumptions: [{ name: "Bills" }],
      },
      {
        seriesId,
        name,
        version: 2,
        status: "active",
        supersedesId: id,
        assumptions: [{ name: "Bills" }, { name: "Bills" }],
      },
    ]);
    expect(() =>
      applyCreateForecastAssumptionSet(restored, { name }, accepted),
    ).toThrow(/4000/);
  });

  it("keeps successors distinct when old series differ only after a long prefix", () => {
    const data = plan();
    const original = firstRow(data.forecastAssumptionSets);
    const prefix = "p".repeat(4000);
    data.forecastAssumptionSets = ["one", "two"].map((id) => ({
      ...original,
      id,
      seriesId: prefix + id,
    }));
    const one = applyVersionForecastAssumptionSet(
      data,
      { id: "one" },
      accepted,
    );
    const both = applyVersionForecastAssumptionSet(
      one,
      { id: "two" },
      accepted,
    );
    const sets = parseAssetTrackerBackup(createAssetTrackerBackup(both)).data
      .forecastAssumptionSets;
    expect(new Set(sets.map((set) => set.id)).size).toBe(4);
    expect(sets.slice(2)).toMatchObject([
      { seriesId: prefix + "one", supersedesId: "one" },
      { seriesId: prefix + "two", supersedesId: "two" },
    ]);
  });

  it("keeps an existing long destination ID through versioning and backup", () => {
    const accountId = "a".repeat(501);
    const data = plan(accountId);
    const income = { ...assumption, kind: "income", accountId } as const;
    const added = applyAddForecastAssumption(data, income);
    const next = applyVersionForecastAssumptionSet(
      added,
      { id: income.setId },
      accepted,
    );
    const saved = parseAssetTrackerBackup(createAssetTrackerBackup(next)).data;
    expect(
      saved.forecastAssumptionSets.map(
        (set) => firstRow(set.assumptions).accountId,
      ),
    ).toEqual([accountId, accountId]);
    expect(() =>
      applyAddForecastAssumption(data, {
        ...income,
        accountId: accountId + "x",
      }),
    ).toThrow(/Account not found/);
    expect(() =>
      applyAddForecastAssumption(data, { ...income, currency: "USD" }),
    ).toThrow(/currency/);
  });

  it("issues distinct forecast-compatible account IDs for long names", () => {
    const input = {
      name: "Savings " + "#".repeat(501),
      provider: "Bank",
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0,
    } as const;
    const first = applyCreateAccount(plan(), input, today);
    const second = applyCreateAccount(first.data, input, today);
    expect(second.account.id).not.toBe(first.account.id);
    expect(second.account.name).toBe(input.name);
    const saved = applyAddForecastAssumption(second.data, {
      ...assumption,
      kind: "income",
      accountId: second.account.id,
    });
    expect(
      ForecastAssumptionSetSchema.parse(firstRow(saved.forecastAssumptionSets))
        .assumptions,
    ).toMatchObject([{ accountId: second.account.id }]);
  });

  it("rejects a 2,001st assumption before changing the active set", () => {
    const data = plan();
    const set = firstRow(data.forecastAssumptionSets);
    set.assumptions = Array.from({ length: 1999 }, (_, i) => ({
      ...assumption,
      id: String(i),
      currency: "GBP",
    }));
    const full = applyAddForecastAssumption(data, assumption);
    expect(() => applyAddForecastAssumption(full, assumption)).toThrow(/2000/);
    expect(full.forecastAssumptionSets[0]?.assumptions).toHaveLength(2000);
    expect(set.assumptions).toHaveLength(1999);
  });

  it("rejects oversized notes on new records while preserving older backups", () => {
    const sourceNotes = "a".repeat(4001);
    const data = plan();
    expect(() =>
      applyAddForecastAssumption(data, { ...assumption, sourceNotes }),
    ).toThrow(/4000/);
    expect(() =>
      applySaveSpendingBaseline(data, { ...baseline, sourceNotes }, accepted),
    ).toThrow(/4000/);
    const saved = applySaveSpendingBaseline(
      applyAddForecastAssumption(data, assumption),
      baseline,
      accepted,
    );
    const backup = createAssetTrackerBackup(saved);
    firstRow(
      firstRow(backup.data.forecastAssumptionSets).assumptions,
    ).sourceNotes = sourceNotes;
    const stored = firstRow(backup.data.spendingBaselines);
    stored.sourceNotes = sourceNotes;
    const restored = parseAssetTrackerBackup(backup).data;
    expect(restored.spendingBaselines?.[0]?.sourceNotes).toBe(sourceNotes);
    const revised = applyVersionForecastAssumptionSet(
      applyAddForecastAssumption(restored, assumption),
      { id: assumption.setId },
      accepted,
    );
    expect(revised.forecastAssumptionSets[1]?.assumptions[0]?.sourceNotes).toBe(
      sourceNotes,
    );
    expect(
      firstRow(firstRow(restored.forecastAssumptionSets).assumptions)
        .sourceNotes,
    ).toBe(sourceNotes);
  });

  it("checks assumption dates and reconciliation periods in stored records", () => {
    const data = plan();
    const saved = applySaveSpendingBaseline(
      applyAddForecastAssumption(data, assumption),
      baseline,
      accepted,
    );
    firstRow(firstRow(saved.forecastAssumptionSets).assumptions).endDate =
      "2026-05-01";
    const stored = firstRow(saved.spendingBaselines);
    stored.source = {
      kind: "reconciled",
      periodStartDate: today,
      periodEndDate: "2026-05-01",
    };
    const result = AssetTrackerDataSchema.safeParse(saved);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "An assumption cannot end before it starts",
      "The reconciliation period cannot end before it starts",
    ]);
  });

  it.each([today, undefined])(
    "checks the end date against the resolved start date (%s)",
    (startDate) => {
      const input = { ...payment, startDate, endDate: "2026-05-31" };
      expect(() => applyAddRecurringFlow(household(), input, today)).toThrow(
        /End date precedes/,
      );
      const sameDay = applyAddRecurringFlow(
        household(),
        { ...input, endDate: today },
        today,
      );
      expect(sameDay.recurringFlows[0]?.startDate).toBe(today);
    },
  );

  it("lets users remove an expired flow saved before date checks", () => {
    const flow = {
      ...payment,
      id: "rent",
      startDate: today,
      endDate: "2026-05-31",
      currency: "GBP",
    };
    expect(RecurringFlowSchema.safeParse(flow).success).toBe(false);
    const stored = AssetTrackerDataSchema.parse({
      ...household(),
      recurringFlows: [flow],
    });
    expect(
      applyDeleteRecurringFlow(stored, { id: flow.id }).recurringFlows,
    ).toEqual([]);
  });

  it("requires a receiving account for converted payments", () => {
    const input = {
      ...payment,
      conversion: { received: { currency: "EUR", amount: 460 } },
    };
    expect(() => AddRecurringFlowInputSchema.parse(input)).toThrow(
      /needs a destination account/,
    );
  });

  it("uses decimal arithmetic for the percentage of a debt", () => {
    const flow = RecurringFlowSchema.parse({
      id: "debt",
      name: "Card",
      toAccountId: "card",
      startDate: today,
      frequency: "monthly",
      formula: { kind: "minimumPayment", percentOfBalance: 0.1, floor: 0 },
    });
    expect(monthlyAmount(flow, -3)).toBe(0.3);
  });
});
