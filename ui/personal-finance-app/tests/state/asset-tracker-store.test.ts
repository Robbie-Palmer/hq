import { describe, expect, it, vi } from "vitest";
import {
  type AssetTrackerApi,
  AssetTrackerStorageError,
} from "@/personal-finance-app/api/assettracker";
import { selectAssetTrackerViews } from "@/personal-finance-app/components/asset-tracker-provider";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib";
import { createAssetTrackerCommandAdapter } from "@/personal-finance-app/state/asset-tracker-command-adapter";
import {
  assetTrackerEvents,
  createAssetTrackerStore,
  replayAssetTrackerActions,
  selectAssetTrackerData,
  selectHasLocalChanges,
  selectLocalDataError,
  selectLocalDataStatus,
} from "@/personal-finance-app/state/asset-tracker-store";
import { sanitizeDiagnostic } from "../../state/asset-tracker-diagnostics";
import { householdPlan } from "../fixtures/retirementPlan";
import { savingsInput } from "../fixtures/saving";

function euroDemoData() {
  const data = getDemoAssetTrackerData();
  return {
    ...data,
    settings: { ...data.settings, baseCurrency: "EUR" as const },
  };
}

describe("Asset Tracker reducers and selectors", () => {
  it("keeps all baseline records when older data has no job scenarios", () => {
    const data = getDemoAssetTrackerData();
    delete data.jobMoveScenarios;
    const views = selectAssetTrackerViews.resultFunc(data);
    expect(views.baselineCashFlows).toEqual(views.futureCashFlows);
  });

  it("keeps shared costs out of the baseline when the linked job is hidden in a member view", () => {
    const data = getDemoAssetTrackerData();
    data.household.activeScope = { kind: "member", memberId: "alex" };
    const job = data.jobMoveScenarios?.[0];
    if (!job) throw new Error("Missing demo job");
    job.householdMemberId = "sam";
    job.includedFutureCashFlowIds = ["kitchen-design-and-survey"];
    const views = selectAssetTrackerViews.resultFunc(data);
    expect(views.jobMoveScenarios.map((j) => j.id)).not.toContain(job.id);
    expect(views.futureCashFlows.map((f) => f.id)).toContain(
      "kitchen-design-and-survey",
    );
    expect(views.baselineCashFlows).toEqual(
      views.futureCashFlows.filter((f) => f.id !== "kitchen-design-and-survey"),
    );
  });

  it("accepts the current persisted load and derives financial views", () => {
    const store = createAssetTrackerStore();
    const data = euroDemoData();

    store.dispatch(assetTrackerEvents.localDataLoadStarted({ requestId: 12 }));
    store.dispatch(
      assetTrackerEvents.localDataLoadAccepted({
        requestId: 12,
        data,
        persisted: true,
      }),
    );

    expect(selectAssetTrackerData(store.getState())).toEqual(data);
    expect(selectHasLocalChanges(store.getState())).toBe(true);
    expect(selectLocalDataStatus(store.getState())).toBe("ready");
    expect(selectAssetTrackerViews(store.getState()).baseCurrency).toBe("EUR");
  });

  it("counts open homes across the household without including hidden balances in a member view", () => {
    const data = getDemoAssetTrackerData();
    data.household.activeScope = { kind: "member", memberId: "alex" };
    data.ownership.accounts["cardiff-property"] = {
      kind: "personal",
      memberId: "sam",
    };
    const views = selectAssetTrackerViews.resultFunc(data);
    const afterClosure = selectAssetTrackerViews.resultFunc({
      ...data,
      accounts: data.accounts.map((a) =>
        a.id === "cardiff-property" ? { ...a, closedAt: "2025-01-01" } : a,
      ),
    });
    expect(afterClosure.householdOpenPropertyCount).toBe(1);
    expect(views.householdOpenPropertyCount).toBe(2);
    expect(
      views.accountDetails
        .filter((a) => a.assetType === "property")
        .map((a) => a.id),
    ).toEqual(["home"]);
  });

  it("keeps mortgage links when a household account needs default ownership", () => {
    const data = getDemoAssetTrackerData();
    const views = selectAssetTrackerViews.resultFunc({
      ...data,
      ownership: { ...data.ownership, accounts: {} },
    });
    expect(
      views.householdAccounts.find((account) => account.id === "home-mortgage"),
    ).toMatchObject({
      linkedAccountId: "home",
      ownership: { kind: "personal", memberId: data.household.members[0]?.id },
    });
  });

  it("loads the current demo generation without flagging local changes", () => {
    const store = createAssetTrackerStore();
    const data = {
      ...getDemoAssetTrackerData(),
      localDatasetId: crypto.randomUUID(),
    };
    store.dispatch(assetTrackerEvents.localDataLoadStarted({ requestId: 3 }));
    store.dispatch(
      assetTrackerEvents.localDataLoadAccepted({
        requestId: 3,
        data,
        persisted: false,
      }),
    );
    expect(selectAssetTrackerData(store.getState()).localDatasetId).toBe(
      data.localDatasetId,
    );
    expect(selectHasLocalChanges(store.getState())).toBe(false);
  });

  it("rejects stale load events", () => {
    const store = createAssetTrackerStore();
    const initial = selectAssetTrackerData(store.getState());

    store.dispatch(assetTrackerEvents.localDataLoadStarted({ requestId: 1 }));
    store.dispatch(assetTrackerEvents.localDataLoadStarted({ requestId: 2 }));
    store.dispatch(
      assetTrackerEvents.localDataLoadAccepted({
        requestId: 1,
        data: euroDemoData(),
        persisted: true,
      }),
    );
    store.dispatch(
      assetTrackerEvents.localDataLoadRejected({
        requestId: 1,
        message: "stale failure",
      }),
    );

    expect(selectAssetTrackerData(store.getState())).toBe(initial);
    expect(selectLocalDataStatus(store.getState())).toBe("loading");
    expect(selectLocalDataError(store.getState())).toBeNull();
  });

  it("does not replace data when a command started before loading completed", () => {
    const store = createAssetTrackerStore();
    const initial = selectAssetTrackerData(store.getState());

    store.dispatch(assetTrackerEvents.localDataLoadStarted({ requestId: 4 }));
    store.dispatch(
      assetTrackerEvents.commandStarted({ operation: "account created" }),
    );
    store.dispatch(
      assetTrackerEvents.localDataLoadAccepted({
        requestId: 4,
        data: euroDemoData(),
        persisted: true,
      }),
    );

    expect(selectAssetTrackerData(store.getState())).toBe(initial);
    expect(selectHasLocalChanges(store.getState())).toBe(false);
    expect(selectLocalDataStatus(store.getState())).toBe("ready");
  });

  it("keeps domain rejections out of storage recovery state", () => {
    const store = createAssetTrackerStore();
    const data = selectAssetTrackerData(store.getState());
    store.dispatch(
      assetTrackerEvents.commandCommitted({
        operation: "initial load",
        data,
        hasLocalChanges: false,
      }),
    );

    store.dispatch(
      assetTrackerEvents.commandRejected({
        operation: "invalid salary rejected",
        storageFailure: false,
        message: null,
      }),
    );

    expect(selectLocalDataStatus(store.getState())).toBe("ready");
    expect(selectLocalDataError(store.getState())).toBeNull();
  });

  it("moves storage rejections into a replayable recovery state", () => {
    const store = createAssetTrackerStore();
    store.dispatch(
      assetTrackerEvents.commandRejected({
        operation: "balance recording rejected",
        storageFailure: true,
        message: "storage unavailable",
      }),
    );

    const replayed = replayAssetTrackerActions(store.getActionLog());

    expect(selectLocalDataStatus(store.getState())).toBe("error");
    expect(selectLocalDataError(store.getState())).toBe("storage unavailable");
    expect(replayed).toEqual(store.getState());
  });

  it("bounds long action logs without losing exact replay", () => {
    const store = createAssetTrackerStore();
    const data = euroDemoData();

    for (let index = 0; index < 150; index += 1) {
      store.dispatch(
        assetTrackerEvents.commandStarted({ operation: `change ${index}` }),
      );
      store.dispatch(
        assetTrackerEvents.commandCommitted({
          operation: `change ${index}`,
          data,
          hasLocalChanges: true,
        }),
      );
    }

    const actions = store.getActionLog();
    expect(actions.length).toBeLessThanOrEqual(100);
    expect(actions[0]?.type).toBe("assetTracker/actionLogCheckpointed");
    expect(replayAssetTrackerActions(actions)).toEqual(store.getState());
  });
});

describe("Asset Tracker failure diagnostics", () => {
  it("loads persisted data through the browser API adapter", async () => {
    const store = createAssetTrackerStore();
    const data = euroDemoData();
    const adapter = createAssetTrackerCommandAdapter(
      store,
      () =>
        ({
          load: vi.fn().mockResolvedValue({ data, persisted: true }),
        }) as unknown as AssetTrackerApi,
    );

    await adapter.load();

    expect(adapter.getApi().load).toHaveBeenCalledOnce();
    expect(selectAssetTrackerData(store.getState())).toEqual(data);
    expect(selectLocalDataStatus(store.getState())).toBe("ready");
  });

  it("reports load failures and cancels results after disposal", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorOutput = vi.spyOn(console, "error").mockImplementation(() => {});
    const failedStore = createAssetTrackerStore();
    const failedAdapter = createAssetTrackerCommandAdapter(
      failedStore,
      () =>
        ({
          load: vi.fn().mockRejectedValue({ birthMonth: "1980-03" }),
        }) as unknown as AssetTrackerApi,
    );

    await failedAdapter.load();

    expect(selectLocalDataStatus(failedStore.getState())).toBe("error");
    expect(selectLocalDataError(failedStore.getState())).toContain(
      "could not read",
    );
    expect(warning).toHaveBeenCalledOnce();
    expect(errorOutput).toHaveBeenCalledOnce();
    expect(
      JSON.stringify([warning.mock.calls, errorOutput.mock.calls]),
    ).not.toContain("1980-03");

    const cancelledStore = createAssetTrackerStore();
    let resolveLoad:
      | ((value: {
          data: ReturnType<typeof euroDemoData>;
          persisted: boolean;
        }) => void)
      | undefined;
    const cancelledAdapter = createAssetTrackerCommandAdapter(
      cancelledStore,
      () =>
        ({
          load: () =>
            new Promise((resolve) => {
              resolveLoad = resolve;
            }),
        }) as unknown as AssetTrackerApi,
    );
    const loading = cancelledAdapter.load();
    cancelledAdapter.dispose();
    resolveLoad?.({ data: euroDemoData(), persisted: true });
    await loading;

    expect(selectLocalDataStatus(cancelledStore.getState())).toBe("loading");
    warning.mockRestore();
    errorOutput.mockRestore();
  });

  it("commits successful commands and reports storage failures", async () => {
    const store = createAssetTrackerStore();
    const adapter = createAssetTrackerCommandAdapter(
      store,
      () => ({}) as AssetTrackerApi,
    );
    const errorOutput = vi.spyOn(console, "error").mockImplementation(() => {});
    const data = euroDemoData();

    await adapter.run("currency changed", async () => data);

    expect(selectAssetTrackerData(store.getState())).toEqual(data);
    expect(selectHasLocalChanges(store.getState())).toBe(true);

    await expect(
      adapter.run("balance recording rejected", async () => {
        throw new AssetTrackerStorageError("write failed");
      }),
    ).rejects.toThrow("write failed");

    expect(selectLocalDataStatus(store.getState())).toBe("error");
    expect(selectLocalDataError(store.getState())).toContain("could not save");
    errorOutput.mockRestore();
  });

  it("resets to demo data and reports reset failures", async () => {
    const store = createAssetTrackerStore();
    const adapter = createAssetTrackerCommandAdapter(
      store,
      () => ({}) as AssetTrackerApi,
    );
    const errorOutput = vi.spyOn(console, "error").mockImplementation(() => {});

    await adapter.reset(async () => getDemoAssetTrackerData());
    expect(selectHasLocalChanges(store.getState())).toBe(false);
    expect(selectLocalDataStatus(store.getState())).toBe("ready");

    await expect(
      adapter.reset(async () => {
        throw new Error("remove failed");
      }),
    ).rejects.toThrow("remove failed");
    expect(selectLocalDataError(store.getState())).toContain("could not reset");
    errorOutput.mockRestore();
  });

  it("omits cleared retirement plans, birth months and State Pension records from diagnostics without mutating the replay log", async () => {
    const store = createAssetTrackerStore();
    const adapter = createAssetTrackerCommandAdapter(
      store,
      () => ({}) as AssetTrackerApi,
    );
    const demo = getDemoAssetTrackerData();
    const data = {
      retirementDraft: householdPlan(),
      ...demo,
      household: {
        ...demo.household,
        relationships: [
          { kind: "married" as const, memberId: "alex", otherMemberId: "sam" },
        ],
        members: demo.household.members.map((member) => ({
          ...member,
          birthMonth: "1981-08",
          defaultCashAccountId: "nationwide-current",
          statePension: {
            startDate: "2050-05-01",
            asOfDate: "2025-09-10",
            annualNet: 7623.45,
            source: "Private pension statement",
            qualifyingYears: 12,
          },
        })),
      },
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await adapter.run("birth month changed", async () => data);
      const state = store.getState();
      expect(
        sanitizeDiagnostic(state).assetData.value.retirementDraft,
      ).toBeUndefined();
      expect(
        JSON.stringify(sanitizeDiagnostic(store.getActionLog())),
      ).not.toContain("retirementDraft");
      expect(state.assetData.value.retirementDraft).toEqual(
        data.retirementDraft,
      );
      await adapter.run("birth month changed", async () => demo);
      await expect(
        adapter.run("save failed", async () => {
          throw new Error("Rejected 1981-08");
        }),
      ).rejects.toThrow("Rejected 1981-08");
      const output = String(log.mock.calls[0]?.[0]);
      expect(output).not.toContain("1981-08");
      expect(output).not.toContain("relationships");
      expect(output).not.toContain("defaultCashAccountId");
      expect(
        sanitizeDiagnostic(state).assetData.value.household.relationships,
      ).toBeUndefined();
      expect(output).not.toContain("retirementDraft");
      expect(output).not.toContain("32123");
      expect(output).not.toContain("birthMonth");
      expect(output).not.toContain("statePension");
      expect(output).not.toContain("Private pension statement");
      expect(output).not.toContain("7623.45");
      expect(JSON.stringify(store.getActionLog())).toContain(
        "Private pension statement",
      );
      expect(JSON.stringify(store.getActionLog())).toContain("1981-08");
      const actions = JSON.parse(output.split("\n").at(-1) ?? "[]");
      expect(replayAssetTrackerActions(actions)).toEqual(store.getState());
    } finally {
      log.mockRestore();
    }
  });

  it("prints an action sequence that reproduces a rejected transition", async () => {
    const store = createAssetTrackerStore();
    const data = selectAssetTrackerData(store.getState());
    store.dispatch(
      assetTrackerEvents.commandCommitted({
        operation: "local data loaded",
        data,
        hasLocalChanges: false,
      }),
    );
    const adapter = createAssetTrackerCommandAdapter(
      store,
      () => ({}) as AssetTrackerApi,
    );
    const errorOutput = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      adapter.run("invalid salary rejected", async () => {
        throw new Error("salary predecessor was not found");
      }),
    ).rejects.toThrow("salary predecessor was not found");

    const output = String(errorOutput.mock.calls[0]?.[0]);
    const actionSequence = JSON.parse(output.split("\n").at(-1) ?? "[]");
    const replayed = replayAssetTrackerActions(actionSequence);

    expect(output).toContain('transition "invalid salary rejected" failed');
    expect(actionSequence.at(-1)).toMatchObject({
      type: "assetTracker/data/commandRejected",
      payload: {
        operation: "invalid salary rejected",
        storageFailure: false,
      },
    });
    expect(replayed).toEqual(store.getState());
    errorOutput.mockRestore();
  });
});

it("isolates household and individual timelines and removes both from diagnostics", () => {
  const data = getDemoAssetTrackerData();
  const members = data.household.members.map(({ id }) => ({
    memberId: id,
    monthlyTakeHome: 1800,
    monthlyPension: 0,
    monthlyLaterIncome: 0,
    stopDate: "2040-03-01",
  }));
  const family = {
    id: "family",
    name: "Together",
    members,
    currency: "GBP" as const,
    annualSpending: 25000,
    endDate: "2070-01-01",
  };
  const own = {
    ...family,
    id: "own",
    name: "Just Alex",
    scopeMemberId: "alex",
    members: members.filter((m) => m.memberId === "alex"),
  };
  data.householdScenarios = [family, own];
  expect(selectAssetTrackerViews.resultFunc(data).householdScenarios).toEqual([
    family,
  ]);
  data.household.activeScope = { kind: "member", memberId: "alex" };
  expect(selectAssetTrackerViews.resultFunc(data).householdScenarios).toEqual([
    own,
  ]);
  expect(sanitizeDiagnostic(data).householdScenarios).toBeUndefined();
  expect(data.householdScenarios).toEqual([family, own]);
});

it("keeps other members' saved scenarios out of the active member's view", () => {
  const data = getDemoAssetTrackerData();
  const { scenario } = savingsInput();
  const alex = { ...scenario, memberId: "alex" };
  const sam = { ...scenario, id: "second", memberId: "sam" };
  data.savingScenarios = [alex, sam];
  expect(selectAssetTrackerViews.resultFunc(data).savingScenarios).toEqual([
    alex,
    sam,
  ]);
  data.household.activeScope = { kind: "member", memberId: "alex" };
  expect(selectAssetTrackerViews.resultFunc(data).savingScenarios).toEqual([
    alex,
  ]);
});

it("uses salary-only pay in planning without presenting it as a saved payment", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    const data = getDemoAssetTrackerData();
    const sam = data.household.members.find((m) => m.id === "sam");
    const role = data.salaryHistory.find(
      (r) => r.id === "sam-fieldwork-full-time",
    );
    if (!sam || !role) throw Error("Missing demo salary");
    sam.defaultCashAccountId = "nationwide-current";
    data.salaryHistory = [
      {
        ...role,
        employeePension: undefined,
        employerPension: undefined,
        takeHomePay: undefined,
      },
    ];
    data.jobMoveScenarios = [];
    data.recurringFlows = [];
    data.ownership.recurringFlows = {};
    const views = selectAssetTrackerViews.resultFunc(data);
    expect(views.estimatedPayIds).toEqual(["sam"]);
    expect(views.forecastFlows).toMatchObject([
      {
        toAccountId: "nationwide-current",
        projection: { kind: "payroll", memberId: "sam" },
      },
    ]);
    expect(views.recurringFlows).toEqual([]);
    expect(
      views.employmentPayReferences.find((r) => r.id === "sam")
        ?.annualRecordedGrossPay,
    ).toBeNull();
    expect(data.recurringFlows).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("uses the latest salary for the planning view without rewriting recorded pay", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));
    const data = getDemoAssetTrackerData();
    const salary = data.recurringFlows.find((f) => f.id === "salary");
    if (!salary) throw Error("Missing salary");
    salary.grossAmount = 5000;
    salary.amount = 3500;
    expect(
      selectAssetTrackerViews
        .resultFunc(data)
        .forecastFlows.find((f) => f.id === "salary")?.amount,
    ).toBe(3500);
    data.ownership.recurringFlows.salary = {
      kind: "personal",
      memberId: "alex",
    };
    const views = selectAssetTrackerViews.resultFunc(data);
    expect(views.recurringFlows.find((f) => f.id === "salary")?.amount).toBe(
      3500,
    );
    const estimate = views.forecastFlows.find((f) => f.id === "salary");
    expect(estimate?.grossAmount).toBe(6000);
    const alex = views.employmentPayReferences.find((r) => r.id === "alex");
    expect(alex?.recordedTakeHome).toBe(42000);
    expect(alex?.annualTakeHome).toBeCloseTo((estimate?.amount ?? 0) * 12);
    expect(salary.amount).toBe(3500);
  } finally {
    vi.useRealTimers();
  }
});
