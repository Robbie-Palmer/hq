import { balanceColumns, pastedPaydays, reviewBalances } from "finance-imports";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASSET_TRACKER_STORAGE_KEY,
  createLocalAssetTrackerApi,
} from "@/personal-finance-app/api/assettracker";
import {
  AssetTrackerDataSchema,
  balanceReviewKey,
  createAssetTrackerBackup,
  defaultTaxProfile,
} from "@/personal-finance-app/domain";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib/demoData";
import { balanceImportSource } from "../../domain/balanceImport";
import {
  scopeAssetTrackerData,
  snapshotOwnershipKey,
} from "../../domain/household";
import { householdPlan } from "../fixtures/retirementPlan";

describe("createLocalAssetTrackerApi", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const pair = {
    memberId: "alex",
    otherMemberId: "sam",
    kind: "cohabiting",
  } as const;
  it("validates cash ownership and keeps account preferences across backups and competing writes", async () => {
    mockLocks();
    const api = createApi();
    const edit = {
      memberId: "alex",
      previous: null,
      accountId: "nationwide-current",
    };
    for (const accountId of [
      "marcus-savings",
      "vanguard-global-all-cap",
      "missing",
    ]) {
      await expect(
        api.setDefaultCashAccount({ ...edit, accountId }),
      ).rejects.toThrow(/open GBP/);
    }
    const result = await api.setDefaultCashAccount(edit);
    expect(window.localStorage.getItem("assettracker:data:v8")).toBeTruthy();
    const backup = createAssetTrackerBackup(result);
    expect(backup.schemaVersion).toBe(10);
    await expect(api.setDefaultCashAccount(edit)).rejects.toThrow(/changed/);
    const clear = { ...edit, accountId: null, previous: edit.accountId };
    const restored = await api.restoreBackup(backup);
    await expect(api.setDefaultCashAccount(clear)).rejects.toThrow(/changed/);
    const cleared = await api.setDefaultCashAccount({
      ...clear,
      localDatasetId: restored.localDatasetId,
    });
    expect(createAssetTrackerBackup(cleared).schemaVersion).toBe(7);
    expect(window.localStorage.getItem("assettracker:data:v8")).toBeTruthy();
  });

  it("keeps separate NI pay through browser storage and backup restore", async () => {
    mockLocks();
    const api = createApi();
    const saved = await api.saveTaxSetup({
      taxYear: "2026-27",
      people: [
        {
          ...defaultTaxProfile("alex"),
          annualTaxableIncomePence: 2_850_000,
          nationalInsurancePayPence: 3_000_000,
        },
      ],
    });
    expect(window.localStorage.getItem("assettracker:data:v8")).toBeTruthy();
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(10);
    const restored = await api.restoreBackup(
      JSON.parse(JSON.stringify(backup)),
    );
    expect(restored.taxPosition?.income.at(-1)).toMatchObject({
      amountPence: 2_850_000,
      nationalInsurancePayPence: 3_000_000,
    });
  });

  it("preserves the payroll continuation choice on restored plans", async () => {
    mockLocks();
    const api = createApi();
    const { data } = await api.load();
    const plan = { ...householdPlan(), continueEstimatedPayroll: true };
    const saved = await api.saveRetirementDraft({
      localDatasetId: data.localDatasetId,
      previous: data.retirementDraft,
      plan,
    });
    expect(window.localStorage.getItem("assettracker:data:v8")).toBeTruthy();
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(10);
    expect((await api.restoreBackup(backup)).retirementDraft).toEqual(plan);
  });

  it("protects relationships across tabs, restores and plan changes", async () => {
    mockLocks();
    const api = createApi();
    const previous = {
      ...pair,
      plannedChange: { kind: "married" as const, when: "2031-02" },
    };
    const initial = await api.setHouseholdRelationship({
      relationship: previous,
    });
    expect(window.localStorage.getItem("assettracker:data:v7")).toBeTruthy();
    const backup = createAssetTrackerBackup(initial);
    expect(backup.schemaVersion).toBe(9);
    expect(backup.summary.storedRecords).toBe(
      createAssetTrackerBackup(getDemoAssetTrackerData()).summary
        .storedRecords + 1,
    );
    await expect(
      api.setHouseholdRelationship({
        relationship: { ...pair, memberId: "sam", otherMemberId: "alex" },
      }),
    ).rejects.toThrow(/changed/);
    const kept = await api.setHouseholdRelationship({
      previous,
      relationship: pair,
    });
    expect(kept.household.relationships).toEqual([previous]);
    const cleared = await api.setHouseholdRelationship({
      previous,
      relationship: { ...pair, plannedChange: null },
    });
    expect(cleared.household.relationships).toEqual([pair]);
    await expect(
      api.setHouseholdRelationship({ previous, relationship: pair }),
    ).rejects.toThrow(/changed/);
    const restored = await api.restoreBackup(backup);
    expect(restored.household.relationships).toEqual([previous]);
    const remove = { previous, relationship: { ...pair, kind: null } };
    await expect(api.setHouseholdRelationship(remove)).rejects.toThrow(
      /changed/,
    );
    const removed = await api.setHouseholdRelationship({
      ...remove,
      localDatasetId: restored.localDatasetId,
    });
    expect(removed.household.relationships).toEqual([]);
    expect(createAssetTrackerBackup(removed).schemaVersion).toBe(7);
    expect(window.localStorage.getItem("assettracker:data:v7")).toBeTruthy();
  });

  it("requires locks and validates household pairs in edits and backups", async () => {
    vi.stubGlobal("navigator", {});
    const api = createApi();
    await expect(
      api.setHouseholdRelationship({ relationship: pair }),
    ).rejects.toThrow(/Web Locks/);
    mockLocks();
    const data = getDemoAssetTrackerData();
    for (const otherMemberId of ["alex", "absent"]) {
      const relationship = { ...pair, otherMemberId };
      await expect(
        api.setHouseholdRelationship({ relationship }),
      ).rejects.toThrow(/different household/);
      expect(() =>
        AssetTrackerDataSchema.parse({
          ...data,
          household: { ...data.household, relationships: [relationship] },
        }),
      ).toThrow(/unique pair/);
    }
    const reversed = { ...pair, memberId: "sam", otherMemberId: "alex" };
    expect(() =>
      AssetTrackerDataSchema.parse({
        ...data,
        household: { ...data.household, relationships: [pair, reversed] },
      }),
    ).toThrow(/unique pair/);
  });

  it("keeps named timelines across backup and restore and rejects older edits", async () => {
    mockLocks();
    const api = createApi();
    const members = ["alex", "sam"].map((memberId) => ({
      memberId,
      monthlyTakeHome: 2000,
      monthlyPension: 0,
      monthlyLaterIncome: 0,
      stopDate: "2040-05-01",
    }));
    const scenario = {
      id: "family",
      name: "Base",
      currency: "GBP" as const,
      annualSpending: 24000,
      members,
      endDate: "2060-01-01",
    };
    const initial = await api.saveHouseholdScenario({
      scenario,
      localDatasetId: undefined,
    });
    const previous = initial.householdScenarios?.[0];
    expect(previous).toEqual(scenario);
    const alternative = {
      ...scenario,
      id: "break",
      name: "Leave",
      compareId: "family",
    };
    await api.saveHouseholdScenario({
      scenario: alternative,
      localDatasetId: undefined,
    });
    const updated = { ...scenario, annualSpending: 25000 };
    const saved = await api.saveHouseholdScenario({
      previous,
      scenario: updated,
      localDatasetId: undefined,
    });
    expect(saved.householdScenarios).toEqual([alternative, updated]);
    expect(window.localStorage.getItem("assettracker:data:v9")).toBeTruthy();
    await expect(
      api.saveHouseholdScenario({ previous, localDatasetId: undefined }),
    ).rejects.toThrow(/changed/);
    await expect(
      api.saveHouseholdScenario({
        previous,
        scenario,
        localDatasetId: undefined,
      }),
    ).rejects.toThrow(/changed/);
    await expect(
      api.saveHouseholdScenario({
        scenario: { ...scenario, id: "partial", members: members.slice(0, 1) },
        localDatasetId: undefined,
      }),
    ).rejects.toThrow(/members changed/);
    await expect(
      api.saveHouseholdScenario({
        scenario: { ...scenario, id: "third", compareId: "missing" },
        localDatasetId: undefined,
      }),
    ).rejects.toThrow(/another timeline/);
    expect(() =>
      AssetTrackerDataSchema.parse({
        ...saved,
        householdScenarios: [updated, updated],
      }),
    ).toThrow(/unique IDs/);
    expect(() =>
      AssetTrackerDataSchema.parse({
        ...saved,
        householdScenarios: [alternative],
      }),
    ).toThrow(/another timeline/);
    expect(() =>
      AssetTrackerDataSchema.parse({
        ...saved,
        householdScenarios: [{ ...updated, compareId: updated.id }],
      }),
    ).toThrow(/another timeline/);
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(11);
    const restored = await api.restoreBackup(backup);
    expect(restored.householdScenarios).toEqual([alternative, updated]);
    await expect(
      api.saveHouseholdScenario({
        previous: alternative,
        localDatasetId: undefined,
      }),
    ).rejects.toThrow(/changed/);
    const { localDatasetId } = restored;
    await api.setActiveHouseholdScope({ kind: "member", memberId: "alex" });
    await expect(
      api.saveHouseholdScenario({ previous: alternative, localDatasetId }),
    ).rejects.toThrow(/changed/);
    const own = {
      ...scenario,
      scopeMemberId: "alex",
      id: "own",
      members: members.slice(0, 1),
    };
    const scoped = await api.saveHouseholdScenario({
      scenario: own,
      localDatasetId,
    });
    expect(scopeAssetTrackerData(scoped).householdScenarios).toEqual([own]);
    const removed = await api.saveHouseholdScenario({
      previous: own,
      localDatasetId,
    });
    expect(removed.householdScenarios).toEqual([alternative, updated]);
    await api.setActiveHouseholdScope({ kind: "household" });
    const edited = { ...alternative, name: "Updated elsewhere" };
    await api.saveHouseholdScenario({
      previous: alternative,
      scenario: edited,
      localDatasetId,
    });
    const unlinked = await api.saveHouseholdScenario({
      previous: updated,
      localDatasetId,
    });
    expect(unlinked.householdScenarios).toEqual([
      { ...edited, compareId: undefined },
    ]);
    expect((await api.load()).data.householdScenarios).toEqual(
      unlinked.householdScenarios,
    );
    const cleared = await api.saveHouseholdScenario({
      previous: unlinked.householdScenarios?.[0],
      localDatasetId,
    });
    expect(createAssetTrackerBackup(cleared).schemaVersion).toBe(7);
    expect(window.localStorage.getItem("assettracker:data:v9")).toBeTruthy();
  });

  it("reserves new workspace and backup versions for move rent", async () => {
    mockLocks();
    const api = createApi();
    const scenario = {
      id: "rent-after-move",
      name: "Rent after moving",
      currency: "GBP" as const,
      annualSpending: 24000,
      endDate: "2060-01-01",
      members: ["alex", "sam"].map((memberId) => ({
        memberId,
        monthlyTakeHome: 2000,
        monthlyPension: 0,
        monthlyLaterIncome: 0,
        stopDate: "2040-05-01",
      })),
      events: [
        {
          id: "move",
          kind: "move" as const,
          label: "Move home",
          date: "2030-01-01",
          propertyId: "cardiff-property",
          cashId: "nationwide-current",
          salePrice: 250000,
          replacementPrice: 0,
          monthlyRent: 1250,
          fees: 2500,
          tax: 0,
        },
      ],
    };

    const saved = await api.saveHouseholdScenario({
      scenario,
      localDatasetId: undefined,
    });

    expect(window.localStorage.getItem("assettracker:data:v12")).toContain(
      '"monthlyRent":1250',
    );
    expect(window.localStorage.getItem("assettracker:data:v11")).toContain(
      "assettracker-moved-to-v12",
    );
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(14);
    expect((await api.restoreBackup(backup)).householdScenarios).toContainEqual(
      scenario,
    );
  });

  it("reserves new workspace and backup versions for a role paused in its first month", async () => {
    mockLocks();
    const api = createApi();
    const scenario = {
      id: "protected-role",
      name: "Protected role",
      currency: "GBP" as const,
      annualSpending: 24000,
      endDate: "2060-01-01",
      members: ["alex", "sam"].map((memberId) => ({
        memberId,
        monthlyTakeHome: 2000,
        monthlyPension: 0,
        monthlyLaterIncome: 0,
        stopDate: "2040-05-01",
      })),
      events: [
        {
          id: "hours",
          kind: "work" as const,
          label: "New hours",
          memberId: "alex",
          date: "2030-03-15",
          monthlyTakeHome: 1500,
          monthlyPension: 0,
        },
        {
          id: "leave",
          kind: "break" as const,
          label: "Protection leave",
          memberId: "alex",
          date: "2030-03-15",
          through: "2030-09-01",
        },
      ],
    };

    const saved = await api.saveHouseholdScenario({
      scenario,
      localDatasetId: undefined,
    });

    expect(window.localStorage.getItem("assettracker:data:v13")).toContain(
      '"id":"protected-role"',
    );
    expect(window.localStorage.getItem("assettracker:data:v12")).toContain(
      "assettracker-moved-to-v13",
    );
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(15);
    expect((await api.restoreBackup(backup)).householdScenarios).toContainEqual(
      scenario,
    );
  });

  it("keeps other members’ saving scenarios and rejects stale saves and deletes", async () => {
    mockLocks();
    const api = createApi();
    const scenario = {
      id: "s",
      name: "School years",
      memberId: "alex",
      allowanceDate: "2026-12-01",
      startDate: "2027-01-01",
      retirementDate: "2036-10-01",
      annualExtra: 1200,
      isaUsed: 0,
      shockPercent: 20,
      tiers: [],
    };
    const initial = await api.saveSavingScenario({ scenario });
    const previous = initial.savingScenarios?.[0];
    const other = { ...scenario, id: "other", memberId: "sam" };
    await api.saveSavingScenario({ scenario: other });
    const updated = { ...scenario, annualExtra: 2400 };
    const saved = await api.saveSavingScenario({ previous, scenario: updated });
    expect(saved.savingScenarios).toEqual([other, updated]);
    expect(window.localStorage.getItem("assettracker:data:v6")).toBeTruthy();
    await expect(api.saveSavingScenario({ previous })).rejects.toThrow(
      /changed/,
    );
    await expect(
      api.saveSavingScenario({ previous, scenario }),
    ).rejects.toThrow(/changed/);
    expect(() =>
      AssetTrackerDataSchema.parse({
        ...saved,
        savingScenarios: [other, other],
      }),
    ).toThrow(/unique IDs/);
    expect(() =>
      AssetTrackerDataSchema.parse({
        ...saved,
        savingScenarios: [{ ...other, memberId: "absent" }],
      }),
    ).toThrow(/member/);
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(8);
    const restored = await api.restoreBackup(backup);
    expect(restored.savingScenarios).toEqual([other, updated]);
    await expect(api.saveSavingScenario({ previous: updated })).rejects.toThrow(
      /changed/,
    );
    const localDatasetId = restored.localDatasetId;
    const scoped = await api.setActiveHouseholdScope({
      kind: "member",
      memberId: "alex",
    });
    expect(scopeAssetTrackerData(scoped).savingScenarios).toEqual([updated]);
    await expect(
      api.saveSavingScenario({ previous: other, localDatasetId }),
    ).rejects.toThrow(/changed/);
    const removed = await api.saveSavingScenario({
      previous: updated,
      localDatasetId,
    });
    expect(removed.savingScenarios).toEqual([other]);
  });

  it("stores member-scoped taxable fund comparisons without replacing another member", async () => {
    mockLocks();
    const api = createApi();
    const loaded = (await api.load()).data;
    const fund = {
      id: "fund",
      memberId: "alex",
      name: "Taxable fund",
      date: "2026-12-27",
      jurisdiction: "england-and-northern-ireland" as const,
      fund: "uk-accumulation" as const,
      rules: "reviewed" as const,
      amount: 10_000,
      pooledCost: 8_000,
      isa: 0,
      pay: 60_000,
      totalReturn: 0.05,
      incomeYield: 0.02,
      dividends: 0,
      interest: 0,
      gains: 0,
      workingYears: 10,
      retirementYears: 30,
      retirementIncome: 0,
      draw: 0,
      firstRoom: 0,
      laterRoom: 0,
      exemptOnly: true,
    };
    const first = await api.saveFundScenarios({
      localDatasetId: loaded.localDatasetId,
      memberId: "alex",
      previous: [],
      scenarios: [fund],
    });
    const other = { ...fund, id: "other", memberId: "sam" };
    await api.saveFundScenarios({
      localDatasetId: first.localDatasetId,
      memberId: "sam",
      previous: [],
      scenarios: [other],
    });
    const updated = { ...fund, amount: 12_000 };
    const saved = await api.saveFundScenarios({
      localDatasetId: first.localDatasetId,
      memberId: "alex",
      previous: [fund],
      scenarios: [updated],
    });
    expect(saved.fundScenarios).toEqual([other, updated]);
    expect(window.localStorage.getItem("assettracker:data:v14")).toBeTruthy();
    await expect(
      api.saveFundScenarios({
        localDatasetId: first.localDatasetId,
        memberId: "alex",
        previous: [fund],
        scenarios: [],
      }),
    ).rejects.toThrow(/changed/);
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(16);
    const restored = await api.restoreBackup(backup);
    expect(restored.fundScenarios).toEqual([other, updated]);
    const scoped = await api.setActiveHouseholdScope({
      kind: "member",
      memberId: "alex",
    });
    expect(scopeAssetTrackerData(scoped).fundScenarios).toEqual([updated]);
  });

  it("preserves legacy forecast titles on load and backup restore", async () => {
    mockLocks();
    const data = getDemoAssetTrackerData();
    const title = "x".repeat(4001);
    const record = data.decisionRecords?.find(
      (d) => d.kind === "adopted-forecast",
    );
    if (!record) throw new Error("Missing demo forecast");
    const legacy = {
      ...data,
      decisionRecords: data.decisionRecords?.map((d) =>
        d.id === record.id ? { ...d, title } : d,
      ),
    };
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );
    const api = createApi();
    const loaded = (await api.load()).data;
    const expected = expect.objectContaining({ id: record.id, title });
    expect(loaded.decisionRecords).toContainEqual(expected);
    const restored = await api.restoreBackup(createAssetTrackerBackup(loaded));
    expect(restored.decisionRecords).toContainEqual(expected);
  });

  it("reserves the workspace and backup version for saved FI projections", async () => {
    mockLocks();
    const data = getDemoAssetTrackerData();
    const fiProjection = {
      target: 200000,
      through: "2040-06-01",
      expectedDate: "2035-01-01",
    };
    const updated = {
      ...data,
      decisionRecords: data.decisionRecords?.map((d) =>
        d.kind === "adopted-forecast" ? { ...d, fiProjection } : d,
      ),
    };
    const api = createApi();
    const backup = createAssetTrackerBackup(updated);
    expect(backup.schemaVersion).toBe(12);
    await api.restoreBackup(backup);
    expect(window.localStorage.getItem("assettracker:data:v10")).toContain(
      "fiProjection",
    );
    expect(window.localStorage.getItem("assettracker:data:v9")).toContain(
      "assettracker-moved-to-v10",
    );
    await api.setActiveHouseholdScope({ kind: "member", memberId: "alex" });
    const saved = (await createApi().load()).data;
    expect(saved.decisionRecords).toContainEqual(
      expect.objectContaining({ fiProjection }),
    );
  });

  it("protects property edits across tabs, local reloads and backup restores", async () => {
    mockLocks();
    const api = createApi();
    const { data } = await api.load();
    const accountId = "cardiff-property";
    const reviewedAccountKey = balanceReviewKey(data, accountId);
    if (!reviewedAccountKey) throw new Error("Missing demo property");
    const period = {
      date: "2024-06-01",
      use: "rental" as const,
      rent: 1200,
      vacancy: 2,
      management: 9,
      insurance: 250,
      repairs: 400,
    };
    const profile = {
      country: "Wales",
      region: "Cardiff",
      purchasePrice: 220000,
      allowableCosts: 2000,
      receiptId: "nationwide-current",
      history: [period],
    };
    const edit = { accountId, reviewedAccountKey, profile };
    await expect(
      api.setPropertyProfile({
        ...edit,
        profile: { ...profile, history: [{ ...period, date: "2099-01-01" }] },
      }),
    ).rejects.toThrow(/earlier date/);
    await expect(
      api.setPropertyProfile({
        ...edit,
        profile: { ...profile, expenseId: "home" },
      }),
    ).rejects.toThrow(/cash account/);
    const saved = await api.setPropertyProfile(edit);
    expect(window.localStorage.getItem("assettracker:data:v11")).toContain(
      "propertyProfile",
    );
    expect(window.localStorage.getItem("assettracker:data:v10")).toContain(
      "assettracker-moved-to-v11",
    );
    const read = async () =>
      (await createApi().load()).data.accounts.find((a) => a.id === accountId)
        ?.propertyProfile;
    expect(await read()).toEqual(profile);
    await expect(
      createApi().setPropertyProfile({ ...edit, profile: null }),
    ).rejects.toThrow(/changed/);
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(13);
    const remove = { ...edit, previous: profile, profile: null };
    await api.setPropertyProfile(remove);
    expect(await read()).toBeUndefined();
    await api.restoreBackup(backup);
    expect(await read()).toEqual(profile);
    await expect(api.setPropertyProfile(remove)).rejects.toThrow(/changed/);
  });

  it("refuses queued replacements when a newer build owns the workspace", async () => {
    mockLocks();
    const api = createApi();
    const backup = createAssetTrackerBackup((await api.load()).data);
    const clear = api.clear();
    const reset = api.reset();
    const restore = api.restoreBackup(backup);
    window.localStorage.setItem("assettracker:data:v15", "newer workspace");
    for (const operation of [
      clear,
      reset,
      restore,
      api.importData(backup.data),
      api.load(),
    ]) {
      await expect(operation).rejects.toThrow(/newer version/);
    }
    expect(window.localStorage.getItem("assettracker:data:v15")).toBe(
      "newer workspace",
    );
    expect(window.localStorage).toHaveLength(1);
  });

  it("round-trips a property and separate pension dates while rejecting stale saves", async () => {
    mockLocks();
    const api = createApi();
    await api.clear();
    const data = await api.createAccount({
      name: "Flat",
      provider: "Example",
      currency: "GBP",
      assetType: "property",
      expectedAnnualReturn: 0.02,
    });
    const plan = {
      ...householdPlan(),
      housingPropertyId: data.accounts[0]?.id,
      housingStrategy: "release-equity" as const,
    };
    expect(plan.housingPropertyId).toBeTruthy();
    const edit = {
      plan,
      previous: undefined,
      localDatasetId: data.localDatasetId,
    };
    const saved = await api.saveRetirementDraft(edit);
    const backup = createAssetTrackerBackup(saved);
    expect(backup.schemaVersion).toBe(7);
    expect(backup.summary.storedRecords).toBe(
      createAssetTrackerBackup(data).summary.storedRecords + 1,
    );
    window.localStorage.setItem("assettracker:data:v4", JSON.stringify(data));
    expect((await createApi().load()).data.retirementDraft).toEqual(plan);
    await expect(api.saveRetirementDraft(edit)).rejects.toThrow(/changed/);
    const restored = await api.restoreBackup(
      JSON.parse(JSON.stringify(backup)),
    );
    expect(restored.retirementDraft).toEqual(plan);
    await expect(
      api.saveRetirementDraft({ ...edit, previous: saved.retirementDraft }),
    ).rejects.toThrow(/changed/);
    const current = {
      ...edit,
      previous: restored.retirementDraft,
      localDatasetId: restored.localDatasetId,
    };
    await expect(
      api.saveRetirementDraft({
        ...current,
        plan: { ...plan, currency: "USD" },
      }),
    ).rejects.toThrow(/changed/);
    const member = await api.setActiveHouseholdScope({
      kind: "member",
      memberId: "primary",
    });
    expect(scopeAssetTrackerData(member).retirementDraft).toBeUndefined();
    await expect(api.saveRetirementDraft(current)).rejects.toThrow(/changed/);
    expect((await api.load()).data.retirementDraft).toEqual(plan);
  });

  it("rejects an equity release without a chosen property in saves and backups", async () => {
    mockLocks();
    const api = createApi();
    const data = await api.clear();
    const plan = {
      ...householdPlan(),
      housingStrategy: "release-equity" as const,
    };
    await expect(
      api.saveRetirementDraft({
        localDatasetId: data.localDatasetId,
        previous: undefined,
        plan,
      }),
    ).rejects.toThrow(/Choose a property/);
    expect(() =>
      createAssetTrackerBackup({ ...data, retirementDraft: plan }),
    ).toThrow(/invalid values/);
    expect((await api.load()).data.retirementDraft).toBeUndefined();
  });

  it("rejects missing properties, non-property accounts and foreign currency property links", async () => {
    mockLocks();
    const api = createApi();
    await api.clear();
    const data = await api.createAccount({
      name: "Savings",
      provider: "Example",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.02,
    });
    const plan = {
      ...householdPlan(),
      housingPropertyId: data.accounts[0]?.id,
    };
    await expect(
      api.saveRetirementDraft({
        plan,
        previous: undefined,
        localDatasetId: data.localDatasetId,
      }),
    ).rejects.toThrow(/Choose a property/);
    for (const accounts of [
      [],
      data.accounts,
      data.accounts.map((a) => ({
        ...a,
        assetType: "property",
        currency: "USD",
      })),
    ]) {
      expect(
        AssetTrackerDataSchema.safeParse({
          ...data,
          accounts,
          retirementDraft: plan,
        }).success,
      ).toBe(false);
    }
    expect((await api.load()).data.retirementDraft).toBeUndefined();
  });

  it("preserves positions across upgrades, backup restore and writes by old tabs", async () => {
    mockLocks();
    const api = createApi();
    const blank = await api.clear();
    const position = {
      positionId: crypto.randomUUID(),
      kind: "loan" as const,
      name: "Trip",
      creditor: "primary",
      outsideParty: "Friend",
      entries: [
        { date: "2026-01-01", kind: "balance" as const, amountPence: 4500 },
      ],
    };
    const change = { action: "save" as const, position };
    const localDatasetId = blank.localDatasetId;
    const saved = await api.savePosition({ change, localDatasetId });
    const backup = createAssetTrackerBackup(saved);
    expect(backup.summary.storedRecords).toBe(
      createAssetTrackerBackup(blank).summary.storedRecords + 1,
    );
    window.localStorage.setItem("assettracker:data:v2", JSON.stringify(blank));
    expect((await createApi().load()).data).toEqual(saved);
    const previous = saved.positions?.[0];
    const remove = {
      action: "remove" as const,
      positionId: position.positionId,
    };
    const edited = await api.savePosition({
      change: { ...change, position: { ...position, name: "Travel" } },
      previous,
      localDatasetId,
    });
    await expect(
      api.savePosition({ change: remove, localDatasetId, previous }),
    ).rejects.toThrow(/changed/);
    await expect(api.savePosition({ change, localDatasetId })).rejects.toThrow(
      /changed/,
    );
    const deleted = await api.savePosition({
      change: remove,
      localDatasetId,
      previous: edited.positions?.[0],
    });
    expect(deleted.positions).toEqual([]);
    await expect(
      api.savePosition({ change: remove, localDatasetId }),
    ).rejects.toThrow(/changed/);
    const restored = await api.restoreBackup(backup);
    expect(restored.positions).toEqual(saved.positions);
    await expect(
      api.savePosition({ change, localDatasetId, previous }),
    ).rejects.toThrow(/changed/);
    const demo = await api.reset();
    window.localStorage.setItem("assettracker:data:v2", JSON.stringify(saved));
    expect(await createApi().load()).toEqual({ data: demo, persisted: false });
  });

  it("keeps a restored forecast after older tabs write or reset their copies", async () => {
    mockLocks();
    const api = createApi();
    const previous = await api.clear();
    const forecast = {
      startDate: "2050-06-01",
      asOfDate: "2024-03-01",
      annualNet: 9100,
      source: "Statement",
    };
    const edit = {
      memberId: "primary",
      forecast,
      previous: null,
      localDatasetId: previous.localDatasetId,
    };
    const saved = await api.setStatePension(edit);
    const backup = createAssetTrackerBackup(saved);
    expect(backup.summary.storedRecords).toBe(
      createAssetTrackerBackup(previous).summary.storedRecords + 1,
    );
    window.localStorage.clear();
    const restored = await api.restoreBackup(
      JSON.parse(JSON.stringify(backup)),
    );
    expect(restored.household.members[0]?.statePension).toEqual(forecast);
    window.localStorage.setItem(
      "assettracker:data:v3",
      JSON.stringify(previous),
    );
    expect((await createApi().load()).data).toEqual(restored);
    await expect(
      api.setStatePension({ ...edit, previous: forecast, forecast: null }),
    ).rejects.toThrow("Profile changed");
    const cleared = await api.clear();
    window.localStorage.setItem("assettracker:data:v3", JSON.stringify(saved));
    expect((await createApi().load()).data).toEqual(cleared);
    const demo = await api.reset();
    window.localStorage.setItem("assettracker:data:v3", JSON.stringify(saved));
    expect(await createApi().load()).toEqual({ data: demo, persisted: false });
  });

  it("requires the shared lock for forecast restores, imports and later writes but allows recovery reads", async () => {
    vi.stubGlobal("navigator", {});
    const api = createApi();
    const before = await api.clear();
    const forecast = {
      startDate: "2055-10-01",
      asOfDate: "2025-01-01",
      annualNet: 7400,
      source: "Statement",
    };
    const data = {
      ...before,
      household: {
        ...before.household,
        members: before.household.members.map((member) => ({
          ...member,
          statePension: forecast,
        })),
      },
    };
    const backup = createAssetTrackerBackup(data);
    const locked = {
      code: "SNAPSHOT_LOCK_UNAVAILABLE",
      message: expect.stringContaining("Web Locks"),
    };
    await expect(api.restoreBackup(backup)).rejects.toMatchObject(locked);
    await expect(api.importData(data)).rejects.toMatchObject(locked);
    expect(window.localStorage.getItem("assettracker:data:v4")).toBeNull();
    expect((await api.load()).data).toEqual(before);

    const request = mockLocks();
    const restored = await api.restoreBackup(backup);
    expect(request).toHaveBeenCalledWith(
      ASSET_TRACKER_STORAGE_KEY,
      expect.any(Function),
    );
    expect(
      JSON.parse(window.localStorage.getItem("assettracker:data:v3") ?? "{}"),
    ).toEqual({ format: "assettracker-moved-to-v4" });
    vi.stubGlobal("navigator", {});
    await expect(api.setWithdrawalRate({ rate: 0.038 })).rejects.toMatchObject(
      locked,
    );
    await expect(api.clear()).rejects.toMatchObject(locked);
    await expect(api.reset()).rejects.toMatchObject(locked);
    expect((await createApi().load()).data).toEqual(restored);
  });

  it("retains the existing browser storage contract", () => {
    expect(ASSET_TRACKER_STORAGE_KEY).toBe("assettracker:data:v1");
  });

  function createApi() {
    return createLocalAssetTrackerApi(window.localStorage);
  }

  it("loads the seed data when nothing is stored", async () => {
    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(false);
    expect(data).toEqual(getDemoAssetTrackerData());
  });

  it("persists mutations across instances", async () => {
    const seed = getDemoAssetTrackerData();
    const accountId = seed.accounts.find((a) => !a.closedAt)?.id;
    if (!accountId) throw new Error("seed data has no open account");

    await createApi().recordBalance({
      accountId,
      date: "2025-06-01",
      balance: 42000,
    });

    const { data, persisted } = await createApi().load();
    expect(persisted).toBe(true);
    expect(data.snapshots).toContainEqual({
      accountId,
      date: "2025-06-01",
      balance: 42000,
    });
  });

  function mockLocks() {
    const request = vi.fn((_name: string, save: () => unknown) =>
      Promise.resolve().then(save),
    );
    vi.stubGlobal("navigator", { locks: { request } });
    return request;
  }

  it("requires a cross-tab lock for imports while leaving manual entry available", async () => {
    vi.stubGlobal("navigator", {});
    const api = createApi();
    const { data } = await api.load();
    const accountId = data.accounts.find((a) => !a.closedAt)?.id;
    if (!accountId) throw new Error("Missing demo account");
    const input = { accountId, date: "2030-04-05", balance: 120 };
    await expect(
      api.recordBalance({
        ...input,
        reviewedAccountKey: balanceReviewKey(data, accountId),
      }),
    ).rejects.toMatchObject({ code: "SNAPSHOT_LOCK_UNAVAILABLE" });
    const reviewedAccountKey = balanceReviewKey(data, accountId);
    if (!reviewedAccountKey) throw new Error("Missing review key");
    await expect(
      api.setAccountWrapper({
        accountId,
        reviewedAccountKey,
        taxWrapper: "isa",
      }),
    ).rejects.toMatchObject({ code: "SNAPSHOT_LOCK_UNAVAILABLE" });
    await expect(
      api.setStatePension({ memberId: "alex", forecast: null, previous: null }),
    ).rejects.toMatchObject({ code: "SNAPSHOT_LOCK_UNAVAILABLE" });
    await expect(
      api.setBirthMonth({
        memberId: "alex",
        birthMonth: "1990-02",
        expectedBirthMonth: null,
      }),
    ).rejects.toMatchObject({
      code: "SNAPSHOT_LOCK_UNAVAILABLE",
      message: expect.stringContaining("birth month"),
    });
    expect((await api.load()).persisted).toBe(false);
    expect((await api.recordBalance(input)).snapshots).toContainEqual(input);
  });

  it("accepts the first imported balance for an account opened without a valuation", async () => {
    mockLocks();
    const api = createApi();
    await api.clear();
    const data = await api.createAccount({
      name: "Rainy day",
      provider: "Example",
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0,
      openingDate: "2025-01-01",
    });
    const { accounts, reviewKey } = balanceImportSource(data);
    const [account] = accounts;
    if (!account) throw new Error("Expected a new account");
    expect(account.snapshots).toEqual([]);
    const balances = [
      { accountId: account.id, date: account.createdAt, balance: 0 },
    ];
    await api.mergeAccountBalances({ reviewKey, balances });
    expect((await api.load()).data.snapshots).toEqual(balances);
  });

  it("writes a whole batch once, preserving other dates and the saved split", async () => {
    const locks = mockLocks();
    const api = createApi();
    const { data } = await api.load();
    const accountId = "marcus-savings";
    const date = "2030-01-01";
    const initial = await api.recordBalance({ accountId, date, balance: 4 });
    const source = balanceImportSource(initial);
    expect(
      source.accounts.find((a) => a.id === accountId)?.snapshots,
    ).toContainEqual({ accountId, date, balance: 4 });
    const balances = [
      { accountId, date, balance: 0 },
      { accountId: "home", date, balance: 100 },
    ];
    const updated = await api.mergeAccountBalances({
      balances,
      reviewKey: source.reviewKey,
    });
    expect(locks).toHaveBeenCalledTimes(2);
    expect(updated.snapshots.filter((s) => s.date === date)).toEqual(balances);
    expect(updated.snapshots.filter((s) => s.date !== date)).toEqual(
      data.snapshots,
    );
    expect(updated.ownership.accounts).toEqual(initial.ownership.accounts);
    expect(
      updated.ownership.snapshots[snapshotOwnershipKey("home", date)],
    ).toEqual(initial.ownership.accounts.home);
    expect((await api.load()).data).toEqual(updated);
  });

  it("keeps a member's balances intact across a change from sole to shared ownership", async () => {
    mockLocks();
    const api = createApi();
    const accountId = "marcus-savings";
    const oldDate = "2030-01-01";
    const newDate = "2030-03-01";
    await api.recordBalance({ accountId, date: oldDate, balance: 10 });
    const data = await api.importAccountHistory({
      accountId,
      balances: [{ date: "2030-02-01", value: 80 }],
      capitalFlows: [],
      ownership: {
        kind: "shared",
        shares: [
          { memberId: "alex", share: 0.5 },
          { memberId: "sam", share: 0.5 },
        ],
      },
    });
    const source = balanceImportSource(data);
    expect(source.memberShare("missing", newDate, "sam")).toBe(0);
    const review = reviewBalances(
      balanceColumns(pastedPaydays(`Date,Joint\n${oldDate},50\n${newDate},50`)),
      { 1: accountId },
      source.accounts,
      (id, date) => source.memberShare(id, date, "sam"),
    );
    expect(review.errors).toEqual([]);
    await api.mergeAccountBalances({
      reviewKey: source.reviewKey,
      balances: review.balances,
    });
    const saved = (await api.load()).data;
    const sam = scopeAssetTrackerData({
      ...saved,
      household: {
        ...saved.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });
    expect(sam.snapshots).toEqual(
      expect.arrayContaining([
        { accountId, date: oldDate, balance: 50 },
        { accountId, date: newDate, balance: 50 },
      ]),
    );
  });

  it.each(["delete", "clear"])(
    "uses the current split when reimporting a date after %s",
    async (operation) => {
      mockLocks();
      const api = createApi();
      const accountId = "nationwide-current";
      const date = "2030-01-01";
      await api.recordBalance({ accountId, date, balance: 100 });
      if (operation === "delete") await api.deleteSnapshot({ accountId, date });
      else await api.clearAccountHistory({ accountId, kind: "balances" });
      const ownership = {
        kind: "shared" as const,
        shares: [
          { memberId: "alex", share: 0.25 },
          { memberId: "sam", share: 0.75 },
        ],
      };
      const data = await api.setAccountOwnership({ accountId, ownership });
      const source = balanceImportSource(data);
      const review = reviewBalances(
        balanceColumns(pastedPaydays(`Date,Joint\n${date},50`)),
        { 1: accountId },
        source.accounts,
        (id, day) => source.memberShare(id, day, "alex"),
      );
      expect(review.balances).toEqual([{ accountId, date, balance: 200 }]);
      await api.mergeAccountBalances({
        reviewKey: source.reviewKey,
        balances: review.balances,
      });
      const saved = (await api.load()).data;
      expect(
        saved.ownership.snapshots[snapshotOwnershipKey(accountId, date)],
      ).toEqual(ownership);
      expect(saved.snapshots).toContainEqual({ accountId, date, balance: 200 });
    },
  );

  it("rejects a personal correction attributed to an earlier owner before writing any row", async () => {
    mockLocks();
    const api = createApi();
    const accountId = "marcus-savings";
    const date = "2030-01-01";
    await api.recordBalance({ accountId, date, balance: 10 });
    const data = await api.importAccountHistory({
      accountId,
      balances: [{ date: "2030-02-01", value: 30 }],
      capitalFlows: [],
      ownership: { kind: "personal", memberId: "alex" },
    });
    await expect(
      api.mergeAccountBalances({
        reviewKey: balanceImportSource(data).reviewKey,
        balances: [
          { accountId, date: "2030-03-01", balance: 90 },
          { accountId, date, balance: 50 },
        ],
      }),
    ).rejects.toMatchObject({ code: "SNAPSHOT_TARGET_CHANGED" });
    expect((await api.load()).data).toEqual(data);
  });

  it("rejects an entire batch when another tab changes a reviewed balance", async () => {
    mockLocks();
    const api = createApi();
    const { data } = await api.load();
    const reviewKey = balanceImportSource(data).reviewKey;
    const row = { accountId: "marcus-savings", date: "2030-01-01", balance: 4 };
    const other = await createApi().recordBalance({ ...row, balance: 8 });
    await expect(
      api.mergeAccountBalances({
        reviewKey,
        balances: [{ ...row, accountId: "home" }, row],
      }),
    ).rejects.toMatchObject({ code: "SNAPSHOT_TARGET_CHANGED" });
    expect((await api.load()).data).toEqual(other);
  });

  it("leaves storage unchanged for a duplicate, unknown account or out-of-range date", async () => {
    mockLocks();
    const api = createApi();
    const { data } = await api.load();
    const reviewKey = balanceImportSource(data).reviewKey;
    const row = { accountId: "marcus-savings", date: "2030-01-01", balance: 4 };
    for (const invalid of [
      row,
      { ...row, accountId: "missing" },
      { ...row, accountId: "old-mutual-pension" },
      { ...row, date: "2000-01-01" },
    ]) {
      await expect(
        api.mergeAccountBalances({ reviewKey, balances: [row, invalid] }),
      ).rejects.toMatchObject({ code: "SNAPSHOT_TARGET_CHANGED" });
    }
    expect((await api.load()).persisted).toBe(false);
  });

  it("rejects a queued statement save when a backup replaces its destination", async () => {
    const request = mockLocks();
    const api = createApi();
    const { data } = await api.load();
    const account = data.accounts.find((a) => !a.closedAt);
    if (!account) throw new Error("Missing demo account");
    const restored = {
      ...data,
      accounts: data.accounts.map((a) =>
        a.id === account.id ? { ...a, provider: "Different provider" } : a,
      ),
    };
    const restore = createApi().restoreBackup(
      createAssetTrackerBackup(restored),
    );
    const save = api.recordBalance({
      accountId: account.id,
      date: "2030-04-05",
      balance: 120,
      reviewedAccountKey: balanceReviewKey(data, account.id),
    });
    await expect(save).rejects.toMatchObject({
      code: "SNAPSHOT_TARGET_CHANGED",
    });
    expect((await api.load()).data).toEqual(await restore);
    expect(request.mock.calls.map(([key]) => key)).toEqual([
      ASSET_TRACKER_STORAGE_KEY,
      ASSET_TRACKER_STORAGE_KEY,
    ]);
  });

  it.each(["restore", "import"])(
    "invalidates pending edits after an identical %s, even when the old ID is supplied",
    async (mode) => {
      mockLocks();
      const api = createApi();
      await api.clear();
      const original = await api.createAccount({
        name: "Investments",
        provider: "Example",
        assetType: "stocks",
        currency: "GBP",
        taxWrapper: "isa",
        expectedAnnualReturn: 0.04,
      });
      const accountId = original.accounts[0]?.id;
      if (!accountId) throw new Error("Missing test account");
      const reviewedAccountKey = balanceReviewKey(original, accountId);
      if (!reviewedAccountKey) throw new Error("Missing review key");
      const backup = createAssetTrackerBackup(original);
      const other = createApi();
      const replacement =
        mode === "restore"
          ? other.restoreBackup(backup)
          : other.importData(original);
      const save = api.recordBalance({
        accountId,
        reviewedAccountKey,
        date: "2030-01-01",
        balance: 100,
      });
      const edit = api.setAccountWrapper({
        accountId,
        reviewedAccountKey,
        taxWrapper: "pension",
      });
      await expect(save).rejects.toMatchObject({
        code: "SNAPSHOT_TARGET_CHANGED",
      });
      await expect(edit).rejects.toMatchObject({
        code: "ACCOUNT_TARGET_CHANGED",
      });
      const loaded = (await api.load()).data;
      expect(loaded).toEqual(await replacement);
      expect(balanceReviewKey(loaded, accountId)).not.toBe(reviewedAccountKey);
      expect(loaded.snapshots).toEqual([]);
      expect(loaded.accounts).toEqual(original.accounts);
      expect(backup.data).not.toHaveProperty("localDatasetId");
    },
  );

  it("keeps Lifetime ISAs illiquid across creation, reclassification and reload", async () => {
    mockLocks();
    const api = createApi();
    const input = {
      name: "Lifetime savings",
      provider: "Bank",
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0,
      liquidity: "cash",
      taxWrapper: "lifetime-isa",
    } as const;
    const data = await api.createAccount(input);
    const account = data.accounts.at(-1);
    if (!account) throw new Error("Missing account");
    expect(account.liquidity).toBe("illiquid");
    await expect(
      api.setAccountLiquidity({ accountId: account.id, liquidity: "cash" }),
    ).rejects.toMatchObject({ code: "INVALID_ACCOUNT_WRAPPER" });
    const next = await api.createAccount({
      ...input,
      name: "Savings",
      taxWrapper: "isa",
    });
    const accountId = next.accounts.at(-1)?.id;
    if (!accountId) throw new Error("Missing ISA");
    await api.setAccountWrapper({
      accountId,
      reviewedAccountKey: balanceReviewKey(next, accountId) ?? "",
      taxWrapper: "lifetime-isa",
    });
    expect((await createApi().load()).data.accounts.slice(-2)).toEqual([
      account,
      expect.objectContaining({
        id: accountId,
        taxWrapper: "lifetime-isa",
        liquidity: "illiquid",
      }),
    ]);
  });

  it("persists wrappers on new and existing investment accounts", async () => {
    mockLocks();
    const api = createApi();
    const input = {
      name: "My investments",
      provider: "Example",
      currency: "GBP",
      assetType: "stocks",
      expectedAnnualReturn: 0.05,
      taxWrapper: "isa",
    } as const;
    const accountId = (await api.createAccount(input)).accounts.at(-1)?.id;
    if (!accountId) throw new Error("Missing new account");
    const read = async () =>
      (await createApi().load()).data.accounts.find((a) => a.id === accountId);
    expect(await read()).toMatchObject(input);
    const key = async () => {
      const value = balanceReviewKey((await api.load()).data, accountId);
      if (!value) throw new Error("Missing review key");
      return value;
    };
    const reviewedAccountKey = await key();
    await api.setAccountWrapper({
      accountId,
      reviewedAccountKey,
      taxWrapper: "pension",
    });
    expect(await read()).toMatchObject({
      taxWrapper: "pension",
      liquidity: "illiquid",
    });
    await expect(
      api.setAccountWrapper({
        accountId,
        reviewedAccountKey,
        taxWrapper: null,
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_TARGET_CHANGED" });
    await api.setAccountWrapper({
      accountId,
      reviewedAccountKey: await key(),
      taxWrapper: null,
    });
    expect((await read())?.taxWrapper).toBeUndefined();
    await expect(
      api.createAccount({ ...input, assetType: "property" }),
    ).rejects.toMatchObject({ code: "INVALID_ACCOUNT_WRAPPER" });
  });

  it("preserves a balance saved in another tab after a statement review starts", async () => {
    mockLocks();
    const review = createApi();
    const otherTab = createApi();
    const { data } = await review.load();
    const accountId = data.accounts.find((a) => !a.closedAt)?.id;
    if (!accountId) throw new Error("seed data has no open account");
    const date = "2030-05-01";
    expect(
      data.snapshots.some((s) => s.accountId === accountId && s.date === date),
    ).toBe(false);

    await otherTab.recordBalance({ accountId, date, balance: 0 });
    const stored = window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY);
    await expect(
      review.recordBalance({
        accountId,
        date,
        balance: 125,
        reviewedAccountKey: balanceReviewKey(data, accountId),
      }),
    ).rejects.toMatchObject({ code: "SNAPSHOT_ALREADY_EXISTS" });
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBe(stored);

    const result = await review.recordBalance({
      accountId,
      date: "2030-05-02",
      balance: 125,
      reviewedAccountKey: balanceReviewKey(data, accountId),
    });
    expect(result.snapshots).toContainEqual({ accountId, date, balance: 0 });
    expect(result.snapshots).toContainEqual({
      accountId,
      date: "2030-05-02",
      balance: 125,
    });
  });

  it("reads current storage after obtaining the cross-tab balance lock", async () => {
    const api = createApi();
    const { data } = await api.load();
    const accountId = data.accounts.find((a) => !a.closedAt)?.id;
    if (!accountId) throw new Error("seed data has no open account");
    const date = "2030-05-01";
    const request = mockLocks();
    const first = api.recordBalance({ accountId, date, balance: 90 });
    const second = createApi().recordBalance({
      accountId,
      date,
      balance: 125,
      reviewedAccountKey: balanceReviewKey(data, accountId),
    });
    await expect(second).rejects.toMatchObject({
      code: "SNAPSHOT_ALREADY_EXISTS",
    });
    expect((await api.load()).data).toEqual(await first);
    expect(request.mock.calls.map(([key]) => key)).toEqual([
      ASSET_TRACKER_STORAGE_KEY,
      ASSET_TRACKER_STORAGE_KEY,
    ]);
  });

  it("persists created accounts", async () => {
    const seed = getDemoAssetTrackerData();
    await createApi().createAccount({
      name: "Premium Bonds",
      provider: "NS&I",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0.04,
      openingBalance: 5000,
      openingDate: "2025-01-01",
    });

    const { data } = await createApi().load();
    expect(data.accounts).toHaveLength(seed.accounts.length + 1);
    expect(data.accounts.map((a) => a.id)).toContain("premium-bonds");
  });

  it("persists mortgage scenarios with linked decision records", async () => {
    const seed = getDemoAssetTrackerData();
    await createApi().saveMortgageScenario({
      name: "Two-year fix",
      recordDecision: true,
      source: {
        mortgageAccountId: "home-mortgage",
        propertyAccountId: "home",
        snapshotDate: "2026-01-31",
      },
      assumptions: {
        purchasePrice: 350_000,
        availableFunds: 150_000,
        depositAmount: 100_000,
        initialAnnualRate: 0.04,
        termMonths: 240,
        repaymentType: "repayment",
        accrualStartDate: "2026-01-31",
        firstPaymentDate: "2026-02-28",
        fixedPeriodEnd: "2031-02-28",
        followOnAnnualRate: 0.055,
        refinanceFee: 999,
        purchaseFees: 500,
        taxes: 7_500,
        transactionCosts: 2_000,
        monthlyOverpayment: 250,
        overpaymentAllowance: 25_000,
        overpaymentChargeRate: 0.05,
      },
    });

    const { data } = await createApi().load();
    expect(data.mortgageScenarios).toHaveLength(
      (seed.mortgageScenarios?.length ?? 0) + 1,
    );
    expect(data.mortgageScenarios).toContainEqual(
      expect.objectContaining({
        id: "two-year-fix",
        name: "Two-year fix",
        decisionRecordId: "two-year-fix-decision",
        source: {
          mortgageAccountId: "home-mortgage",
          propertyAccountId: "home",
          snapshotDate: "2026-01-31",
        },
      }),
    );
    expect(data.decisionRecords).toHaveLength(
      (seed.decisionRecords?.length ?? 0) + 1,
    );
    expect(data.decisionRecords).toContainEqual({
      id: "two-year-fix-decision",
      kind: "mortgage",
      title: "Two-year fix",
      scenarioId: "two-year-fix",
      recordedAt: expect.any(String),
      status: "recorded",
    });
  });

  it("persists a forecast, its observation, and a later interpretation", async () => {
    const api = createApi();
    await api.createDecisionRecord({
      question: "Should we invest the cash reserve?",
      decisionDate: "2026-10-17",
      selectedScenario: { id: "invest", label: "Invest £10,000" },
      rationale: "The emergency fund remains funded.",
      action: "Invest £10,000.",
      forecast: {
        calculationVersion: "portfolio-v1",
        lineage: [
          {
            id: "fact",
            kind: "financial-fact",
            label: "Cash",
            value: "£30,000",
            source: "Bank statement",
            validAt: "2026-10-17",
          },
          {
            id: "rate",
            kind: "rate",
            label: "Return",
            value: "5%",
            source: "Planning policy",
            validAt: "2026-10-17",
          },
          {
            id: "tax",
            kind: "tax-rule",
            label: "ISA allowance",
            value: "£20,000",
            source: "HMRC",
            validAt: "2026-10-17",
          },
          {
            id: "assumption",
            kind: "assumption",
            label: "Contributions",
            value: "£500 monthly",
            source: "Household plan",
            validAt: "2026-10-17",
          },
        ],
        checkpoints: [
          {
            id: "year-one",
            label: "Portfolio after one year",
            dueDate: "2027-10-17",
            expectedAmount: 16_650,
            currency: "GBP",
          },
        ],
      },
    });
    const tracked = (await api.load()).data.decisionRecords?.find(
      (decision) =>
        decision.kind === "tracked" &&
        decision.selectedScenario.id === "invest",
    );
    if (tracked?.kind !== "tracked")
      throw new Error("Expected tracked decision");
    const originalForecast = structuredClone(tracked.forecast);

    await api.recordDecisionObservation({
      decisionId: tracked.id,
      checkpointId: "year-one",
      actualAmount: 15_300,
      note: "One contribution was missed.",
      divergenceSources: [
        {
          kind: "changed-reality",
          label: "Missed contribution",
          impactAmount: -500,
        },
      ],
    });
    await api.addDecisionInterpretation({
      decisionId: tracked.id,
      reason: "The contribution assumption was wrong.",
      revisedRationale: "The investment remains affordable at £400 monthly.",
      assumptionChanges: [
        {
          label: "Monthly contribution",
          previousValue: "£500",
          revisedValue: "£400",
        },
      ],
    });

    const saved = (await createApi().load()).data.decisionRecords?.find(
      (decision) => decision.id === tracked.id,
    );
    if (saved?.kind !== "tracked") throw new Error("Expected tracked decision");
    expect(saved.forecast).toEqual(originalForecast);
    expect(saved.observations).toHaveLength(1);
    expect(saved.interpretations).toHaveLength(1);
  });

  it("persists editable job-move scenarios through portable data", async () => {
    const api = createApi();
    const saved = await api.saveJobMoveScenario({
      scenario: {
        name: "Leave work",
        employmentStatus: "unemployed",
        transitionDate: "2027-04-01",
        baseGrossPay: 0,
        variableGrossPay: 0,
        payFrequency: "monthly",
        currency: "GBP",
        jurisdiction: "England",
        employeePensionRate: 0,
        employeePensionMethod: "salarySacrifice",
        employerPensionRate: 0,
        replacedRecurringFlowIds: ["salary"],
      },
    });
    const scenario = saved.jobMoveScenarios?.find(
      ({ name }) => name === "Leave work",
    );
    if (scenario == null) throw new Error("Expected saved scenario");

    await api.duplicateJobMoveScenario({ id: scenario.id });
    const duplicated = (await createApi().load()).data;
    expect(duplicated.jobMoveScenarios).toContainEqual(
      expect.objectContaining({ name: "Leave work copy" }),
    );

    const restored = await createApi().importData(
      JSON.parse(JSON.stringify(duplicated)),
    );
    expect(restored.jobMoveScenarios).toEqual(duplicated.jobMoveScenarios);

    await api.deleteJobMoveScenario({ id: scenario.id });
    expect((await createApi().load()).data.jobMoveScenarios).not.toContainEqual(
      expect.objectContaining({ id: scenario.id }),
    );
  });

  it("protects a referenced job across views and rejects a stale timeline after deletion", async () => {
    mockLocks();
    const api = createApi();
    const scenario = {
      name: "New break",
      employmentStatus: "unemployed" as const,
      transitionDate: "2027-04-01",
      baseGrossPay: 0,
      variableGrossPay: 0,
      payFrequency: "monthly" as const,
      currency: "GBP" as const,
      jurisdiction: "England",
      employeePensionRate: 0,
      employeePensionMethod: "salarySacrifice" as const,
      employerPensionRate: 0,
      replacedRecurringFlowIds: ["salary"],
    };
    const saved = await api.saveJobMoveScenario({ scenario });
    const job = saved.jobMoveScenarios?.find((j) => j.name === scenario.name);
    if (!job) throw new Error("Missing offer");
    const timeline = {
      id: "family",
      name: "Time off",
      currency: "GBP" as const,
      annualSpending: 24000,
      endDate: "2060-01-01",
      members: ["alex", "sam"].map((memberId) => ({
        memberId,
        monthlyTakeHome: 2000,
        monthlyPension: 0,
        monthlyLaterIncome: 0,
        stopDate: "2040-05-01",
      })),
      events: [
        {
          kind: "job" as const,
          id: "break",
          label: "Time off",
          memberId: "alex",
          jobId: job.id,
          date: job.transitionDate,
        },
      ],
    };
    const edit = { scenario: timeline, localDatasetId: saved.localDatasetId };
    await api.saveHouseholdScenario(edit);
    await api.setActiveHouseholdScope({ kind: "member", memberId: "alex" });
    await expect(
      createApi().deleteJobMoveScenario({ id: job.id }),
    ).rejects.toThrow(/saved timeline/);
    await expect(
      api.saveJobMoveScenario({
        id: job.id,
        scenario: { ...scenario, transitionDate: "2027-05-01" },
      }),
    ).rejects.toThrow(/saved timeline/);
    await api.saveJobMoveScenario({
      id: job.id,
      scenario: { ...scenario, name: "Renamed" },
    });
    await api.setActiveHouseholdScope({ kind: "household" });
    await api.saveHouseholdScenario({
      previous: timeline,
      localDatasetId: saved.localDatasetId,
    });
    await api.deleteJobMoveScenario({ id: job.id });
    await expect(api.saveHouseholdScenario(edit)).rejects.toThrow(
      /Job changed or missing/,
    );
    // Older workspaces can omit the entire job library.
    const { localDatasetId } = await api.importData({
      ...getDemoAssetTrackerData(),
      jobMoveScenarios: undefined,
    });
    await expect(
      api.saveHouseholdScenario({ scenario: timeline, localDatasetId }),
    ).rejects.toThrow(/Job changed or missing/);
  });

  it("patches only the reviewed job scenario and rejects stale comparison saves", async () => {
    const api = createApi();
    const saved = await api.saveJobMoveScenario({
      scenario: {
        name: "Offer",
        employmentStatus: "employed",
        transitionDate: "2027-04-01",
        employer: "Example",
        roleStartDate: "2027-04-01",
        currency: "GBP",
        baseGrossPay: 50000,
        destinationAccountId: getDemoAssetTrackerData().accounts[0]?.id,
        replacedRecurringFlowIds: ["salary"],
      },
    });
    const offer = saved.jobMoveScenarios?.find(({ name }) => name === "Offer");
    if (!offer) throw new Error("Missing offer");
    const input = {
      localDatasetId: saved.localDatasetId,
      id: offer.id,
      expectedUpdatedAt: offer.updatedAt,
      comparison: {
        salariedRole: "prospective",
        salariedWeeksOff: 5,
        workingDaysPerWeek: 5,
        dayRate: 450,
        annualCosts: 0,
        directorSalary: 12570,
      },
    } as const;
    vi.stubGlobal("navigator", {});
    await expect(api.saveConsultancyComparison(input)).rejects.toThrow(
      "Web Locks",
    );
    mockLocks();
    await expect(
      api.saveConsultancyComparison({ ...input, localDatasetId: "other" }),
    ).rejects.toThrow("scenario changed");
    await expect(
      api.saveConsultancyComparison({
        ...input,
        comparison: { ...input.comparison, dayRate: 0 },
      }),
    ).rejects.toThrow();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(offer.updatedAt));
    try {
      const first = api.saveConsultancyComparison(input);
      const stale = createApi().saveConsultancyComparison({
        ...input,
        comparison: { ...input.comparison, dayRate: 900 },
      });
      expect((await first).jobMoveScenarios).toContainEqual({
        ...offer,
        updatedAt: new Date(Date.parse(offer.updatedAt) + 1).toISOString(),
        consultancyComparison: input.comparison,
      });
      await expect(stale).rejects.toThrow("scenario changed");
    } finally {
      vi.useRealTimers();
    }
    const edited = await api.saveJobMoveScenario({
      id: offer.id,
      scenario: { ...offer, name: "Revised" },
    });
    expect(edited.jobMoveScenarios).toContainEqual(
      expect.objectContaining({
        name: "Revised",
        replacedRecurringFlowIds: ["salary"],
        consultancyComparison: input.comparison,
      }),
    );
  });

  it("persists an atomic account-history import", async () => {
    const seed = getDemoAssetTrackerData();
    const accountId = seed.accounts.find((account) => !account.closedAt)?.id;
    if (!accountId) throw new Error("seed data has no open account");

    await createApi().importAccountHistory({
      accountId,
      balances: [{ date: "2025-01-31", value: 15000 }],
      capitalFlows: [{ date: "2025-01-31", value: 500 }],
    });

    const { data } = await createApi().load();
    expect(data.snapshots).toContainEqual({
      accountId,
      date: "2025-01-31",
      balance: 15000,
    });
    expect(data.capitalFlows).toContainEqual({
      accountId,
      date: "2025-01-31",
      amount: 500,
    });
  });

  it("persists clearing one account history without removing the account", async () => {
    const api = createApi();
    const seed = getDemoAssetTrackerData();
    const accountId = seed.snapshots[0]?.accountId;
    if (!accountId) throw new Error("seed data has no balance history");

    await api.clearAccountHistory({ accountId, kind: "balances" });

    const { data } = await createApi().load();
    expect(data.accounts.some((account) => account.id === accountId)).toBe(
      true,
    );
    expect(data.snapshots.some((row) => row.accountId === accountId)).toBe(
      false,
    );
    expect(data.snapshots.some((row) => row.accountId !== accountId)).toBe(
      true,
    );
  });

  it("rejects corrupt stored JSON without overwriting it", async () => {
    const corrupt = "{not json";
    window.localStorage.setItem(ASSET_TRACKER_STORAGE_KEY, corrupt);

    const api = createApi();
    await expect(api.load()).rejects.toThrow();
    await expect(
      api.createAccount({
        name: "Must not replace saved data",
        provider: "Test provider",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0,
      }),
    ).rejects.toThrow();
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBe(
      corrupt,
    );
  });

  it("rejects stored data that fails validation", async () => {
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify({ accounts: [{ id: "broken" }], snapshots: [] }),
    );

    await expect(createApi().load()).rejects.toThrow();
  });

  it("loads older saved data with no capital-flow collection", async () => {
    const { capitalFlows: _capitalFlows, ...legacy } =
      getDemoAssetTrackerData();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.capitalFlows).toEqual([]);
  });

  it("loads older saved data with no income history", async () => {
    const { incomeHistory: _incomeHistory, ...legacy } =
      getDemoAssetTrackerData();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.incomeHistory).toEqual([]);
  });

  it("loads older saved data with no salary history", async () => {
    const { salaryHistory: _salaryHistory, ...legacy } =
      getDemoAssetTrackerData();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.salaryHistory).toEqual([]);
  });

  it("migrates old saved data to one stable local household member", async () => {
    const seed = getDemoAssetTrackerData();
    const {
      forecastAssumptionSets: _forecastAssumptionSets,
      futureCashFlows: _futureCashFlows,
      household: _household,
      ownership: _ownership,
      planningCases: _planningCases,
      ...legacy
    } = seed;
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.household.members).toEqual([
      { id: "primary", displayName: "Me" },
    ]);
    expect(data.accounts).toEqual(seed.accounts);
    const firstAccount = data.accounts[0];
    if (firstAccount == null) throw new Error("Seed has no account");
    expect(data.ownership.accounts[firstAccount.id]).toEqual({
      kind: "personal",
      memberId: "primary",
    });
  });

  it("preserves other profile changes and rejects conflicting forecasts across tabs", async () => {
    mockLocks();
    const first = createApi();
    const second = createApi();
    const forecast = {
      startDate: "2056-05-01",
      asOfDate: "2024-01-01",
      annualNet: 9200.32,
      source: "Personal statement",
      qualifyingYears: 15,
      accruedNet: 4400,
    };
    const edit = { memberId: "alex", forecast, previous: null };
    await first.setStatePension(edit);
    await second.setBirthMonth({
      memberId: "alex",
      birthMonth: "1989-05",
      expectedBirthMonth: null,
    });
    await expect(
      second.setStatePension({
        ...edit,
        forecast: { ...forecast, annualNet: 9999 },
      }),
    ).rejects.toThrow("Profile changed");
    const { data } = await createApi().load();
    expect(data.household.members[0]).toMatchObject({
      id: "alex",
      birthMonth: "1989-05",
      statePension: forecast,
    });
    expect(data.household.members[1]?.statePension).toBeUndefined();
    const clear = { ...edit, forecast: null, previous: forecast };
    const cleared = await second.setStatePension(clear);
    expect(cleared.household.members[0]?.statePension).toBeUndefined();
    expect(cleared.household.members[0]?.birthMonth).toBe("1989-05");
    await expect(first.setStatePension(clear)).rejects.toThrow(
      "Profile changed",
    );
    await first.reset();
    await expect(first.setStatePension(edit)).rejects.toThrow(
      "Profile changed",
    );
  });

  it("rejects future statements and invalid amounts before changing the workspace", async () => {
    mockLocks();
    const api = createApi();
    const before = await api.load();
    const forecast = {
      startDate: "2055-01-01",
      asOfDate: "2999-01-01",
      annualNet: 8000,
      source: "Estimate",
    };
    const edit = { memberId: "alex", forecast, previous: null };
    await expect(api.setStatePension(edit)).rejects.toThrow("today or earlier");
    await expect(
      api.setStatePension({
        ...edit,
        forecast: { ...forecast, asOfDate: "2024-01-01", annualNet: 0 },
      }),
    ).rejects.toThrow();
    expect(await api.load()).toEqual(before);
  });

  it("serializes competing birth edits under the shared storage lock", async () => {
    const request = mockLocks();
    const edit = {
      memberId: "alex",
      birthMonth: "1990-02",
      expectedBirthMonth: null,
    };
    const first = createApi().setBirthMonth(edit);
    const stale = createApi().setBirthMonth({ ...edit, birthMonth: "2000-03" });
    await expect(stale).rejects.toThrow("Profile changed");
    expect(request.mock.calls.map(([key]) => key)).toEqual([
      ASSET_TRACKER_STORAGE_KEY,
      ASSET_TRACKER_STORAGE_KEY,
    ]);
    expect((await createApi().load()).data).toEqual(await first);
    // A client that only knows the old raw format must fail before rewriting it.
    const stored = JSON.parse(
      window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY) ?? "{}",
    );
    expect(AssetTrackerDataSchema.safeParse(stored).success).toBe(false);
    expect(stored.data.household.members[0].birthMonth).toBe("1990-02");
  });

  it("retires pre-reset drafts even when the demo member and expected month match", async () => {
    mockLocks();
    const edit = {
      memberId: "alex",
      birthMonth: "1990-02",
      expectedBirthMonth: null,
    };
    const api = createApi();
    await api.setBirthMonth(edit);
    const demo = await createApi().reset();
    await expect(api.setBirthMonth(edit)).rejects.toThrow("Profile changed");
    expect((await api.load()).persisted).toBe(false);
    const fresh = { ...edit, localDatasetId: demo.localDatasetId };
    const saved = await api.setBirthMonth(fresh);
    expect(saved.household.members[0]?.birthMonth).toBe(edit.birthMonth);
    await createApi().reset();
    await expect(api.setBirthMonth(fresh)).rejects.toThrow("Profile changed");
  });

  it("saves a birth month independently of a rename and rejects stale edits across tabs", async () => {
    mockLocks();
    const first = createApi();
    const second = createApi();
    const input = {
      memberId: "alex",
      birthMonth: "1990-02",
      expectedBirthMonth: null,
    };
    await second.renameHouseholdMember({
      memberId: "alex",
      displayName: "Alexandra",
    });
    await first.setBirthMonth(input);
    await expect(
      second.setBirthMonth({ ...input, birthMonth: "1988-03" }),
    ).rejects.toThrow("Profile changed");
    const { data } = await createApi().load();
    expect(data.household.members[0]).toEqual({
      id: "alex",
      displayName: "Alexandra",
      birthMonth: "1990-02",
    });
    expect(data.household.members[1]).toEqual({
      id: "sam",
      displayName: "Sam",
    });
    await second.renameHouseholdMember({ memberId: "alex", displayName: "Al" });
    await first.setBirthMonth({
      ...input,
      birthMonth: null,
      expectedBirthMonth: "1990-02",
    });
    expect((await createApi().load()).data.household.members[0]).toEqual({
      id: "alex",
      displayName: "Al",
    });
  });

  it("prevents invalid dates and edits left open across a backup restore", async () => {
    mockLocks();
    const api = createApi();
    const edit = {
      memberId: "alex",
      birthMonth: "1990-02",
      expectedBirthMonth: null,
    };
    await expect(
      api.setBirthMonth({ ...edit, birthMonth: "2999-02" }),
    ).rejects.toThrow("Invalid birth month");
    await expect(
      api.setBirthMonth({ ...edit, memberId: "unknown" }),
    ).rejects.toThrow("Unknown household member");
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBeNull();
    const restored = await api.restoreBackup(
      createAssetTrackerBackup(getDemoAssetTrackerData()),
    );
    await expect(api.setBirthMonth(edit)).rejects.toThrow("Profile changed");
    const saved = await api.setBirthMonth({
      ...edit,
      localDatasetId: restored.localDatasetId,
    });
    expect(saved.household.members[0]?.birthMonth).toBe("1990-02");
  });

  it("persists household members, display names, scope, and account ownership", async () => {
    const api = createApi();
    await api.addHouseholdMember({ displayName: "Jordan" });
    await api.renameHouseholdMember({
      memberId: "alex",
      displayName: "Alexandra",
    });
    await api.setActiveHouseholdScope({ kind: "member", memberId: "jordan" });
    const accountId = getDemoAssetTrackerData().accounts[0]?.id;
    if (accountId == null) throw new Error("Seed has no account");
    await api.setAccountOwnership({
      accountId,
      ownership: {
        kind: "shared",
        shares: [
          { memberId: "alex", share: 0.6 },
          { memberId: "jordan", share: 0.4 },
        ],
      },
    });

    const { data } = await createApi().load();
    expect(data.household).toEqual({
      id: "household",
      members: [
        { id: "alex", displayName: "Alexandra" },
        { id: "sam", displayName: "Sam" },
        { id: "jordan", displayName: "Jordan" },
      ],
      activeScope: { kind: "member", memberId: "jordan" },
    });
    expect(data.ownership.accounts[accountId]).toEqual({
      kind: "shared",
      shares: [
        { memberId: "alex", share: 0.6 },
        { memberId: "jordan", share: 0.4 },
      ],
    });
  });

  it("loads older saved data with no planned expenditures", async () => {
    const { plannedExpenditures: _plannedExpenditures, ...legacy } =
      getDemoAssetTrackerData();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.plannedExpenditures).toEqual([]);
  });

  it("defaults the withdrawal rate in older saved settings", async () => {
    const seed = getDemoAssetTrackerData();
    const legacy = {
      ...seed,
      settings: {
        expectedAnnualInflation: seed.settings.expectedAnnualInflation,
      },
    };
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(legacy),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.settings.withdrawalRate).toBe(0.04);
    expect(data.settings.baseCurrency).toBe("GBP");
    expect(data.settings.valuationMaxAgeDays).toBe(7);
  });

  it("persists the household base currency", async () => {
    await createApi().setBaseCurrency({ currency: "USD" });

    const { data } = await createApi().load();

    expect(data.settings.baseCurrency).toBe("USD");
  });

  it("repairs duplicate persisted income dates without hiding the portfolio", async () => {
    const seed = getDemoAssetTrackerData();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify({
        ...seed,
        incomeHistory: [
          { date: "2025-01-31", amount: 4_100 },
          { date: "2025-01-31", amount: 4_200 },
        ],
      }),
    );

    const { data, persisted } = await createApi().load();

    expect(persisted).toBe(true);
    expect(data.accounts).toEqual(seed.accounts);
    expect(data.incomeHistory).toEqual([
      { date: "2025-01-31", amount: 4_200, currency: "GBP" },
    ]);
  });

  it("refuses income writes without Web Locks before changing saved data", async () => {
    vi.stubGlobal("navigator", {});
    const api = createApi();
    const saved = await api.setWithdrawalRate({ rate: 0.035 });
    const error = {
      code: "SNAPSHOT_LOCK_UNAVAILABLE",
      message: expect.stringContaining("income history"),
    };
    await expect(
      api.importIncomeHistory({
        income: [{ date: "2025-01-31", amount: 2500 }],
        ownership: { kind: "personal", memberId: "sam" },
      }),
    ).rejects.toMatchObject(error);
    await expect(api.clearIncomeHistory()).rejects.toMatchObject(error);
    expect((await createApi().load()).data).toEqual(saved);
  });

  it("serializes simultaneous imports by different members on the workspace lock", async () => {
    const request = mockLocks();
    const date = "2025-01-31";
    const receipts = [
      { memberId: "alex", amount: 3500 },
      { memberId: "sam", amount: 2500 },
    ];
    await Promise.all(
      receipts.map(({ memberId, amount }) =>
        createApi().importIncomeHistory({
          income: [{ date, amount }],
          ownership: { kind: "personal", memberId },
        }),
      ),
    );
    expect(request.mock.calls.map(([key]) => key)).toEqual([
      ASSET_TRACKER_STORAGE_KEY,
      ASSET_TRACKER_STORAGE_KEY,
    ]);
    expect((await createApi().load()).data.incomeHistory).toEqual([
      ...getDemoAssetTrackerData().incomeHistory,
      ...receipts.map((receipt) => ({ ...receipt, date, currency: "GBP" })),
    ]);
  });

  it("isolates member receipts from an older tab restoring, clearing or resetting its copy", async () => {
    mockLocks();
    const api = createApi();
    const blank = await api.clear();
    const restored = await api.importData(getDemoAssetTrackerData());
    const saved = await api.importIncomeHistory({
      income: [{ date: "2025-01-31", amount: 2500 }],
      ownership: { kind: "personal", memberId: "sam" },
    });
    for (const legacy of [restored, blank]) {
      window.localStorage.setItem(
        ASSET_TRACKER_STORAGE_KEY,
        JSON.stringify(legacy),
      );
      expect((await createApi().load()).data).toEqual(saved);
    }
    window.localStorage.setItem(
      "assettracker:demo-generation",
      crypto.randomUUID(),
    );
    window.localStorage.removeItem(ASSET_TRACKER_STORAGE_KEY);
    const edited = await api.setWithdrawalRate({ rate: 0.035 });
    expect(edited.incomeHistory).toEqual(saved.incomeHistory);
    expect((await createApi().load()).data).toEqual(edited);

    const cleared = await api.clear();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(restored),
    );
    expect((await createApi().load()).data).toEqual(cleared);
    const demo = await api.reset();
    window.localStorage.setItem(
      ASSET_TRACKER_STORAGE_KEY,
      JSON.stringify(blank),
    );
    expect(await createApi().load()).toEqual({ data: demo, persisted: false });
    expect(demo.localDatasetId).not.toBe(cleared.localDatasetId);
  });

  it("keeps the prior working copy if migration runs out of storage", async () => {
    mockLocks();
    const api = createApi();
    const saved = await api.setWithdrawalRate({ rate: 0.035 });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });
    try {
      await expect(
        api.importIncomeHistory({
          income: [{ date: "2025-01-31", amount: 3500 }],
        }),
      ).rejects.toThrow("Browser storage could not be written");
    } finally {
      setItem.mockRestore();
    }
    expect((await createApi().load()).data).toEqual(saved);
  });

  it("keeps the upgraded copy when there is no room for a legacy marker", async () => {
    mockLocks();
    const original = Storage.prototype.setItem;
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === ASSET_TRACKER_STORAGE_KEY)
          throw new DOMException("Storage full", "QuotaExceededError");
        original.call(this, key, value);
      });
    try {
      const saved = await createApi().importIncomeHistory({
        income: [{ date: "2025-01-31", amount: 3500 }],
      });
      expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBeNull();
      expect((await createApi().load()).data).toEqual(saved);
    } finally {
      setItem.mockRestore();
    }
  });

  it("never falls back to stale income when the upgraded copy is corrupt", async () => {
    const api = createApi();
    await api.setWithdrawalRate({ rate: 0.035 });
    window.localStorage.setItem("assettracker:data:v2", "");
    await expect(api.load()).rejects.toThrow();
    await expect(api.setWithdrawalRate({ rate: 0.04 })).rejects.toThrow();
    expect(window.localStorage.getItem("assettracker:data:v2")).toBe("");
  });

  it("keeps same-day receipts separate through a reload, backup restore and primary history changes", async () => {
    mockLocks();
    const api = createApi();
    const date = "2025-01-31";
    const sam = { kind: "personal", memberId: "sam" } as const;
    await api.importIncomeHistory({ income: [{ date, amount: 3500 }] });
    const imported = await api.importIncomeHistory({
      income: [{ date, amount: 2500 }],
      ownership: sam,
    });
    const raw = JSON.parse(
      window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY) ?? "{}",
    );
    expect(AssetTrackerDataSchema.safeParse(raw).success).toBe(false);
    expect((await createApi().load()).data.incomeHistory).toEqual(
      imported.incomeHistory,
    );
    const backup = createAssetTrackerBackup(imported);
    expect(backup.schemaVersion).toBe(7);
    window.localStorage.clear();
    await createApi().restoreBackup(JSON.parse(JSON.stringify(backup)));
    window.localStorage.removeItem(ASSET_TRACKER_STORAGE_KEY);
    expect((await createApi().load()).data.incomeHistory).toEqual(
      imported.incomeHistory,
    );
    const replaced = await createApi().importIncomeHistory({
      income: [{ date, amount: 3750 }],
    });
    expect(replaced.incomeHistory).toEqual([
      { date, memberId: "sam", amount: 2500, currency: "GBP" },
      { date, memberId: "alex", amount: 3750, currency: "GBP" },
    ]);
    await createApi().clearIncomeHistory();
    expect((await createApi().load()).data.incomeHistory).toEqual([
      { date, memberId: "sam", amount: 2500, currency: "GBP" },
    ]);
  });

  it("leaves a saved shared total intact when an individual import overlaps it", async () => {
    mockLocks();
    const api = createApi();
    const seed = getDemoAssetTrackerData();
    await api.restoreBackup(createAssetTrackerBackup(seed));
    const before = window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY);
    await expect(
      api.importIncomeHistory({
        income: [{ date: "2024-06-01", amount: 90 }],
        ownership: { kind: "personal", memberId: "sam" },
      }),
    ).rejects.toThrow(/shared income total/);
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBe(before);
  });

  it("persists portfolio income history and the withdrawal rate", async () => {
    mockLocks();
    const api = createApi();
    await api.importIncomeHistory({
      income: [{ date: "2025-01-31", amount: 4_500 }],
    });
    await api.setWithdrawalRate({ rate: 0.035 });

    const { data } = await createApi().load();
    expect(data.incomeHistory).toEqual([
      { date: "2025-01-31", amount: 4_500, currency: "GBP", memberId: "alex" },
    ]);
    expect(data.settings.withdrawalRate).toBe(0.035);
  });

  it("persists planned expenditures", async () => {
    const api = createApi();
    const source = getDemoAssetTrackerData().accounts.find(
      (account) => account.id === "nationwide-current",
    );
    if (!source) throw new Error("seed data has no current account");

    await api.addPlannedExpenditure({
      name: "Large purchase",
      amount: 15_000,
      date: "2099-08-01",
      fromAccountId: source.id,
    });

    const { data } = await createApi().load();
    expect(data.plannedExpenditures).toContainEqual({
      id: "large-purchase",
      name: "Large purchase",
      amount: 15_000,
      date: "2099-08-01",
      fromAccountId: source.id,
    });
    expect(data.futureCashFlows).toContainEqual(
      expect.objectContaining({
        id: "large-purchase",
        name: "Large purchase",
        kind: "commitment",
      }),
    );

    const withoutExpenditure = await api.deletePlannedExpenditure({
      id: "large-purchase",
    });
    expect(withoutExpenditure.plannedExpenditures).toEqual([]);
    expect(withoutExpenditure.futureCashFlows).not.toContainEqual(
      expect.objectContaining({ id: "large-purchase" }),
    );
  });

  it("persists planning cases, commitments, decisions, and actual cash flows", async () => {
    const api = createApi();
    const source = getDemoAssetTrackerData().accounts.find(
      (account) =>
        account.id === "nationwide-current" && account.currency === "GBP",
    );
    if (!source) throw new Error("seed data has no GBP current account");

    await api.createPlanningCase({
      name: "Summer plans",
      labels: ["shared"],
      targetDate: "2099-08-01",
    });
    await api.addCommitment({
      name: "Firm booking",
      planningCaseId: "summer-plans",
      labels: [],
      currency: "GBP",
      refundable: true,
      stages: [
        {
          fromAccountId: source.id,
          dueDate: "2099-03-01",
          amount: 1_000,
        },
      ],
    });
    await api.addCashFlowDecision({
      name: "Optional upgrade",
      planningCaseId: "summer-plans",
      labels: [],
      currency: "GBP",
      confidence: 0.7,
      dependencyIds: ["firm-booking"],
      alternativeToIds: [],
      stages: [
        {
          fromAccountId: source.id,
          expectedDate: "2099-05-01",
          minimumAmount: 500,
          expectedAmount: 750,
          maximumAmount: 1_000,
        },
      ],
    });
    await api.setCashFlowDecisionStatus({
      id: "optional-upgrade",
      status: "selected",
    });
    await api.recordActualCashFlow({
      futureCashFlowId: "firm-booking",
      stageId: "payment-1",
      date: "2026-01-01",
      amount: 250,
      direction: "payment",
    });

    const { data } = await createApi().load();
    expect(data.planningCases).toContainEqual(
      expect.objectContaining({ id: "summer-plans", name: "Summer plans" }),
    );
    expect(data.futureCashFlows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "firm-booking",
          kind: "commitment",
          stages: [
            expect.objectContaining({
              actuals: [expect.objectContaining({ amount: 250 })],
            }),
          ],
        }),
        expect.objectContaining({
          id: "optional-upgrade",
          kind: "decision",
          status: "selected",
        }),
      ]),
    );
  });

  it("persists reusable, versioned household forecast assumptions", async () => {
    const seed = getDemoAssetTrackerData();
    const account = seed.accounts.find(
      (candidate) =>
        candidate.currency === "GBP" &&
        candidate.closedAt == null &&
        candidate.assetType === "cash",
    );
    const member = seed.household.members[0];
    if (account == null || member == null) {
      throw new Error("seed data has no eligible account or household member");
    }
    const api = createApi();

    await api.createForecastAssumptionSet({ name: "Household baseline" });
    await api.addForecastAssumption({
      setId: "household-baseline-v1",
      name: "Temporary take-home change",
      kind: "income",
      startDate: "2099-01-01",
      endDate: "2099-06-30",
      monthlyChange: { minimum: -600, expected: -500, maximum: -350 },
      currency: "GBP",
      confidence: 0.7,
      ownership: { kind: "personal", memberId: member.id },
      accountId: account.id,
      source: { kind: "manual-take-home" },
      sourceNotes: "Based on current payslips",
    });
    await api.versionForecastAssumptionSet({
      id: "household-baseline-v1",
    });

    const { data } = await createApi().load();
    expect(data.incomeHistory).toEqual(seed.incomeHistory);
    expect(data.forecastAssumptionSets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "household-baseline-v1",
          status: "superseded",
          assumptions: [
            expect.objectContaining({
              name: "Temporary take-home change",
              monthlyChange: {
                minimum: -600,
                expected: -500,
                maximum: -350,
              },
              source: { kind: "manual-take-home" },
            }),
          ],
        }),
        expect.objectContaining({
          id: "household-baseline-v2",
          version: 2,
          status: "active",
          supersedesId: "household-baseline-v1",
        }),
      ]),
    );
  });

  it("persists transfers and history deletions", async () => {
    mockLocks();
    const api = createApi();
    const seed = getDemoAssetTrackerData();
    const accountId = seed.accounts.find((account) => !account.closedAt)?.id;
    if (!accountId) throw new Error("seed data has no open account");

    const transferred = await api.recordTransfer({
      date: "2099-01-01",
      toAccountId: accountId,
      amount: 100,
    });
    expect(transferred.transfers).toContainEqual(
      expect.objectContaining({ toAccountId: accountId, amount: 100 }),
    );

    const withoutSnapshot = await api.deleteSnapshot({
      accountId,
      date: "2099-01-01",
    });
    expect(withoutSnapshot.snapshots).not.toContainEqual(
      expect.objectContaining({ accountId, date: "2099-01-01" }),
    );

    await api.importAccountHistory({
      accountId,
      capitalFlows: [{ date: "2098-01-01", value: 50 }],
      balances: [],
    });
    const withoutCapitalFlow = await api.deleteCapitalFlow({
      accountId,
      date: "2098-01-01",
    });
    expect(withoutCapitalFlow.capitalFlows).not.toContainEqual(
      expect.objectContaining({ accountId, date: "2098-01-01" }),
    );

    const withoutIncome = await api.clearIncomeHistory();
    expect(withoutIncome.incomeHistory).toEqual([]);
  });

  it("persists account lifecycle and portfolio settings", async () => {
    const api = createApi();
    const accountId = getDemoAssetTrackerData().accounts.find(
      (account) => !account.closedAt,
    )?.id;
    if (!accountId) throw new Error("seed data has no open account");

    await api.setExpectedReturn({
      accountId,
      rate: 0.05,
      effectiveFrom: "2099-01-01",
    });
    await api.setAccountLiquidity({ accountId, liquidity: "liquid" });
    await api.setInflation({ rate: 0.025 });
    const configured = await api.setNetWorthTarget({
      target: 1_000_000,
      inTodaysMoney: true,
    });
    expect(configured.settings).toMatchObject({
      expectedAnnualInflation: 0.025,
      targetNetWorth: { amount: 1_000_000, currency: "GBP" },
      targetNetWorthIsReal: true,
    });

    await api.createAccount({
      name: "Temporary account",
      provider: "Test provider",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0,
    });
    const closed = await api.closeAccount({
      accountId: "temporary-account",
      closedAt: "2099-01-01",
    });
    expect(
      closed.accounts.find((account) => account.id === "temporary-account"),
    ).toMatchObject({ closedAt: "2099-01-01" });
  });

  it("persists and materializes recurring flows", async () => {
    const api = createApi();
    const accountId = getDemoAssetTrackerData().accounts.find(
      (account) => !account.closedAt,
    )?.id;
    if (!accountId) throw new Error("seed data has no open account");

    const withFlow = await api.addRecurringFlow({
      name: "Test income",
      toAccountId: accountId,
      amount: 100,
      frequency: "monthly",
      startDate: "2099-01-01",
    });
    expect(withFlow.recurringFlows).toContainEqual(
      expect.objectContaining({ id: "test-income" }),
    );

    const materialized = await api.materializeFlow({
      flowId: "test-income",
      throughDate: "2099-02-01",
    });
    expect(
      materialized.transfers.filter(
        (transfer) => transfer.flowId === "test-income",
      ),
    ).toHaveLength(2);

    const withoutFlow = await api.deleteRecurringFlow({ id: "test-income" });
    expect(withoutFlow.recurringFlows).not.toContainEqual(
      expect.objectContaining({ id: "test-income" }),
    );
  });

  it("rejects importing data that fails validation", async () => {
    await expect(
      createApi().importData({ accounts: "nope" }),
    ).rejects.toThrow();
  });

  it("rejects importing data with orphan snapshots", async () => {
    await expect(
      createApi().importData({
        accounts: [],
        snapshots: [{ accountId: "ghost", date: "2024-01-01", balance: 1 }],
      }),
    ).rejects.toThrow(/unknown account/);
  });

  it("imports and persists a valid export", async () => {
    const exported = getDemoAssetTrackerData();
    const imported = await createApi().importData(exported);

    expect(imported).toEqual({
      ...exported,
      localDatasetId: expect.any(String),
    });
    const { persisted } = await createApi().load();
    expect(persisted).toBe(true);
  });

  it("restores a complete household backup into a clean browser", async () => {
    const data = getDemoAssetTrackerData();
    const backup = createAssetTrackerBackup(data, "2026-10-08T16:00:00.000Z");

    const restored = await createApi().restoreBackup(backup);
    const loaded = await createApi().load();

    expect(restored).toEqual({ ...data, localDatasetId: expect.any(String) });
    expect(loaded.persisted).toBe(true);
    expect(loaded.data).toEqual(restored);
    expect(loaded.data.household.members).toHaveLength(2);
    expect(loaded.data.ownership).toEqual(data.ownership);
  });

  it("does not mutate stored data when a backup fails validation", async () => {
    const api = createApi();
    await api.setInflation({ rate: 0.031 });
    const before = window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY);
    const backup = createAssetTrackerBackup(
      getDemoAssetTrackerData(),
      "2026-10-08T16:00:00.000Z",
    );

    await expect(
      api.restoreBackup({
        ...backup,
        summary: { ...backup.summary, accounts: 999 },
      }),
    ).rejects.toThrow(/summary does not match/);
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBe(before);
  });

  it("round-trips salary provenance and prior accepted facts", async () => {
    const api = createApi();
    const seededSalaryCount = getDemoAssetTrackerData().salaryHistory.length;
    const original = {
      id: "salary-fixture-2",
      person: "Alex Example",
      employer: "Northstar Ltd",
      employmentId: "northstar-engineer",
      currency: "GBP" as const,
      jurisdiction: "UK",
      effectiveStart: "2021-04-01",
      effectiveEnd: "2021-09-30",
      payFrequency: "monthly" as const,
      amountKind: "annualSalary" as const,
      grossPay: 48_000,
      source: {
        kind: "file" as const,
        fileName: "salary.csv",
        fingerprint: "fixture",
        row: 2,
      },
      acceptedAt: "2025-01-01T00:00:00.000Z",
    };
    await api.importSalaryHistory({ records: [original] });
    await api.importSalaryHistory({ records: [original] });
    const before = window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY);
    await expect(
      api.importSalaryHistory({
        records: [
          {
            ...original,
            id: "another-row",
            effectiveStart: "2021-03-01",
            source: { ...original.source, row: 3 },
          },
          { ...original, grossPay: 51_000 },
        ],
      }),
    ).rejects.toThrow(/Row 2.*No rows were saved/);
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBe(before);
    const corrected = await api.saveSalaryRecord({
      correctsId: original.id,
      facts: {
        person: original.person,
        employer: original.employer,
        employmentId: original.employmentId,
        currency: original.currency,
        jurisdiction: original.jurisdiction,
        effectiveStart: original.effectiveStart,
        effectiveEnd: original.effectiveEnd,
        payFrequency: original.payFrequency,
        amountKind: original.amountKind,
        grossPay: 50_000,
      },
    });

    expect(corrected.salaryHistory).toHaveLength(seededSalaryCount + 2);
    expect(corrected.salaryHistory).toContainEqual(original);
    const restored = await createApi().importData(
      JSON.parse(JSON.stringify(corrected)),
    );
    expect(restored.salaryHistory).toEqual(corrected.salaryHistory);
  });

  it("persists accepted HMRC observations locally without duplicating a re-import", async () => {
    const api = createApi();
    const input = {
      rows: [
        {
          memberId: "alex",
          taxYear: "2024-25",
          payeReference: "123/AB456",
          observedTaxablePay: 22_500,
          observedIncomeTax: 890.35,
          sources: [
            {
              api: "individual-income" as const,
              version: "1.2" as const,
              fingerprint: "a".repeat(64),
              importedAt: "2026-10-31T10:00:00.000Z",
              objectPath: "/employments/0/payFromEmployment",
            },
            {
              api: "individual-tax" as const,
              version: "1.1" as const,
              fingerprint: "b".repeat(64),
              importedAt: "2026-10-31T10:00:00.000Z",
              objectPath: "/employments/0/taxTakenOffPay",
            },
          ],
        },
      ],
      labels: { "123/AB456": "Invented employer" },
    };

    await api.acceptHmrcImport(input);
    await api.acceptHmrcImport(input);
    const loaded = await createApi().load();

    expect(loaded.data.hmrcEmploymentObservations).toEqual([
      expect.objectContaining({
        memberId: "alex",
        taxYear: "2024-25",
        payeReference: "123/AB456",
        observedTaxablePay: 22_500,
        observedIncomeTax: 890.35,
        acceptedAt: expect.any(String),
        sources: input.rows[0]?.sources,
      }),
    ]);
    expect(loaded.data.hmrcEmploymentLabels).toEqual([
      expect.objectContaining({
        payeReference: "123/AB456",
        label: "Invented employer",
        source: "manual",
      }),
    ]);
  });

  it("stores an explicit no-pension answer in a rollback-compatible form", async () => {
    const seed = getDemoAssetTrackerData();
    const api = createApi();
    await api.saveSalaryRecord({
      facts: {
        person: "Alex Example",
        employer: "Northstar Ltd",
        employmentId: "northstar-engineer",
        currency: "GBP",
        jurisdiction: "England",
        effectiveStart: "2015-07-01",
        payFrequency: "monthly",
        amountKind: "annualSalary",
        grossPay: 48_000,
        employeePension: { arrangement: "none", basis: "unknown" },
        employerPension: { arrangement: "none", basis: "unknown" },
      },
    });

    const raw = window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY);
    if (raw == null) throw new Error("Expected saved Asset Tracker data");
    const stored = AssetTrackerDataSchema.parse(JSON.parse(raw));
    const storedRecord = stored.salaryHistory.at(-1);
    expect(storedRecord?.employeePension?.arrangement).toBe("unknown");
    expect(storedRecord?.employerPension?.arrangement).toBe("unknown");

    const { data } = await api.load();
    const restored = data.salaryHistory.at(-1);
    expect(data.salaryHistory).toHaveLength(seed.salaryHistory.length + 1);
    expect(restored?.employeePension?.arrangement).toBe("none");
    expect(restored?.employerPension?.arrangement).toBe("none");
  });

  it("reset clears stored data and returns the seed", async () => {
    const api = createApi();
    const seed = getDemoAssetTrackerData();
    const accountId = seed.accounts.find((a) => !a.closedAt)?.id;
    if (!accountId) throw new Error("seed data has no open account");
    await api.recordBalance({ accountId, date: "2025-06-01", balance: 1 });

    const data = await api.reset();

    expect(data).toEqual({ ...seed, localDatasetId: expect.any(String) });
    expect(window.localStorage.getItem(ASSET_TRACKER_STORAGE_KEY)).toBeNull();
    const { persisted, data: reloaded } = await createApi().load();
    expect(reloaded).toEqual(data);
    expect(persisted).toBe(false);
  });

  it("persists a blank slate instead of falling back to the demo seed", async () => {
    const data = await createApi().clear();

    expect(data.accounts).toEqual([]);
    expect(data.snapshots).toEqual([]);
    expect(data.capitalFlows).toEqual([]);

    const loaded = await createApi().load();
    expect(loaded.persisted).toBe(true);
    expect(loaded.data).toEqual(data);
  });
});
