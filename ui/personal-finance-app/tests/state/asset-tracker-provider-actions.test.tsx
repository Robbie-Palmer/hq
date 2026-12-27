import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const adapterState = vi.hoisted(() => ({
  apiCalls: [] as string[],
  disposeCalls: 0,
  loadCalls: 0,
  operations: [] as string[],
  resetCalls: 0,
}));

vi.mock("@/personal-finance-app/state/asset-tracker-command-adapter", () => {
  const api = new Proxy(
    {},
    {
      get: (_target, property) => async () => {
        adapterState.apiCalls.push(String(property));
        if (property === "load")
          return { data: getDemoAssetTrackerData(), persisted: false };
      },
    },
  );
  return {
    createAssetTrackerCommandAdapter: () => ({
      dispose: () => {
        adapterState.disposeCalls += 1;
      },
      getApi: () => api,
      load: async () => {
        adapterState.loadCalls += 1;
      },
      reset: async (command: (target: object) => Promise<unknown>) => {
        adapterState.resetCalls += 1;
        await command(api);
      },
      run: async (
        operation: string,
        command: (target: object) => Promise<unknown>,
      ) => {
        adapterState.operations.push(operation);
        await command(api);
      },
    }),
  };
});

import {
  type AssetTrackerContextValue,
  AssetTrackerProvider,
  useAssetTracker,
} from "@/personal-finance-app/components/asset-tracker-provider";
import { selectAssetTrackerFields } from "@/personal-finance-app/components/asset-tracker-selectors";
import { createAssetTrackerBackup } from "@/personal-finance-app/domain";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib";

let tracker: AssetTrackerContextValue | null = null;

function CaptureTracker() {
  tracker = useAssetTracker();
  return null;
}

function getTracker(): AssetTrackerContextValue {
  if (tracker == null)
    throw new Error("Asset Tracker context was not captured");
  return tracker;
}

function renderProvider(children: ReactNode = <CaptureTracker />) {
  return render(<AssetTrackerProvider>{children}</AssetTrackerProvider>);
}

const commandMappings = [
  [
    "setDefaultCashAccount",
    "setDefaultCashAccount",
    "default cash account updated",
  ],
  [
    "setHouseholdRelationship",
    "setHouseholdRelationship",
    "household relationship updated",
  ],
  [
    "saveHouseholdScenario",
    "saveHouseholdScenario",
    "household timelines updated",
  ],
  ["saveSavingScenario", "saveSavingScenario", "saving scenarios updated"],
  [
    "saveFundScenarios",
    "saveFundScenarios",
    "taxable fund comparisons updated",
  ],
  ["saveRetirementDraft", "saveRetirementDraft", "retirement plan saved"],
  ["savePosition", "savePosition", "loan or equity updated"],
  ["createAccount", "createAccount", "account created"],
  ["mergeAccountBalances", "mergeAccountBalances", "account balances imported"],
  ["recordBalance", "recordBalance", "balance recorded"],
  ["recordTransfer", "recordTransfer", "transfer recorded"],
  ["closeAccount", "closeAccount", "account closed"],
  ["clearAccountHistory", "clearAccountHistory", "account history cleared"],
  ["deleteSnapshot", "deleteSnapshot", "snapshot deleted"],
  ["deleteCapitalFlow", "deleteCapitalFlow", "capital flow deleted"],
  ["importAccountHistory", "importAccountHistory", "account history imported"],
  ["importIncomeHistory", "importIncomeHistory", "income history imported"],
  ["importSalaryHistory", "importSalaryHistory", "salary history imported"],
  ["acceptHmrcImport", "acceptHmrcImport", "HMRC import accepted"],
  ["saveSalaryRecord", "saveSalaryRecord", "salary record saved"],
  ["deleteSalaryRecord", "deleteSalaryRecord", "salary record deleted"],
  ["saveTaxSetup", "saveTaxSetup", "tax setup saved"],
  ["clearIncomeHistory", "clearIncomeHistory", "income history cleared"],
  ["addRecurringFlow", "addRecurringFlow", "recurring flow added"],
  ["createPlanningCase", "createPlanningCase", "planning case created"],
  [
    "addPlanningChecklistItem",
    "addPlanningChecklistItem",
    "planning checklist item added",
  ],
  [
    "setPlanningChecklistItemStatus",
    "setPlanningChecklistItemStatus",
    "planning checklist status changed",
  ],
  ["addCommitment", "addCommitment", "commitment added"],
  ["addCashFlowDecision", "addCashFlowDecision", "cash-flow decision added"],
  [
    "updateCashFlowDecision",
    "updateCashFlowDecision",
    "cash-flow decision updated",
  ],
  [
    "setCashFlowDecisionStatus",
    "setCashFlowDecisionStatus",
    "cash-flow decision status changed",
  ],
  ["setCommitmentStatus", "setCommitmentStatus", "commitment status changed"],
  ["recordActualCashFlow", "recordActualCashFlow", "actual cash flow recorded"],
  ["deleteFutureCashFlow", "deleteFutureCashFlow", "future cash flow deleted"],
  [
    "createForecastAssumptionSet",
    "createForecastAssumptionSet",
    "forecast assumption set created",
  ],
  [
    "addForecastAssumption",
    "addForecastAssumption",
    "forecast assumption added",
  ],
  [
    "versionForecastAssumptionSet",
    "versionForecastAssumptionSet",
    "forecast assumption set versioned",
  ],
  [
    "deleteForecastAssumption",
    "deleteForecastAssumption",
    "forecast assumption deleted",
  ],
  [
    "addPlannedExpenditure",
    "addPlannedExpenditure",
    "planned expenditure added",
  ],
  ["deleteRecurringFlow", "deleteRecurringFlow", "recurring flow deleted"],
  [
    "deletePlannedExpenditure",
    "deletePlannedExpenditure",
    "planned expenditure deleted",
  ],
  ["materializeFlow", "materializeFlow", "recurring flow materialized"],
  ["setExpectedReturn", "setExpectedReturn", "expected return changed"],
  ["setAccountWrapper", "setAccountWrapper", "account wrapper changed"],
  ["setAccountLiquidity", "setAccountLiquidity", "account liquidity changed"],
  ["setMortgageTerms", "setMortgageTerms", "mortgage terms changed"],
  [
    "setPropertyValueSelection",
    "setPropertyValueSelection",
    "property value selection changed",
  ],
  ["setInflation", "setInflation", "inflation changed"],
  ["setBaseCurrency", "setBaseCurrency", "base currency changed"],
  ["setWithdrawalRate", "setWithdrawalRate", "withdrawal rate changed"],
  ["saveMortgageScenario", "saveMortgageScenario", "mortgage scenario saved"],
  ["createDecisionRecord", "createDecisionRecord", "decision record created"],
  [
    "revisitAdoptedDecision",
    "revisitAdoptedDecision",
    "adopted decision revisited",
  ],
  [
    "recordDecisionObservation",
    "recordDecisionObservation",
    "decision observation recorded",
  ],
  [
    "addDecisionInterpretation",
    "addDecisionInterpretation",
    "decision interpretation added",
  ],
  [
    "saveEmergencyFundPlan",
    "saveEmergencyFundPlan",
    "emergency fund plan saved",
  ],
  ["saveSpendingBaseline", "saveSpendingBaseline", "spending baseline saved"],
  [
    "saveConsultancyComparison",
    "saveConsultancyComparison",
    "consultancy comparison saved",
  ],
  ["saveJobMoveScenario", "saveJobMoveScenario", "job-move scenario saved"],
  [
    "duplicateJobMoveScenario",
    "duplicateJobMoveScenario",
    "job-move scenario duplicated",
  ],
  [
    "deleteJobMoveScenario",
    "deleteJobMoveScenario",
    "job-move scenario deleted",
  ],
  ["setNetWorthTarget", "setNetWorthTarget", "net-worth target changed"],
  ["setStatePension", "setStatePension", "State Pension forecast changed"],
  ["setBirthMonth", "setBirthMonth", "birth month changed"],
  ["addHouseholdMember", "addHouseholdMember", "household member added"],
  [
    "renameHouseholdMember",
    "renameHouseholdMember",
    "household member renamed",
  ],
  [
    "setActiveHouseholdScope",
    "setActiveHouseholdScope",
    "household scope changed",
  ],
  ["setAccountOwnership", "setAccountOwnership", "account ownership changed"],
  ["clearData", "clear", "all data cleared"],
  ["restoreBackup", "restoreBackup", "backup restored"],
] as const;

describe("AssetTrackerProvider action facade", () => {
  beforeEach(() => {
    tracker = null;
    adapterState.apiCalls = [];
    adapterState.disposeCalls = 0;
    adapterState.loadCalls = 0;
    adapterState.operations = [];
    adapterState.resetCalls = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("forwards every public mutation through a named adapter operation", async () => {
    const view = renderProvider();
    const actions = getTracker() as unknown as Record<
      string,
      (...arguments_: unknown[]) => unknown
    >;

    await act(async () => {
      for (const [actionName] of commandMappings) {
        const action = actions[actionName];
        if (action == null)
          throw new Error(`Missing provider action: ${actionName}`);
        await action({}, {});
      }
      await getTracker().adoptDecisionForecast({
        decisionIds: ["single-storey-extension"],
        horizonMonths: 36,
        reserveMonths: 6,
      });
      await getTracker().resetData();
    });

    expect(adapterState.operations).toEqual([
      ...commandMappings.map(([, , operation]) => operation),
      "decision forecast adopted",
    ]);
    expect(adapterState.apiCalls).toEqual([
      ...commandMappings.map(([, apiMethod]) => apiMethod),
      "adoptDecisionForecast",
      "reset",
    ]);
    expect(adapterState.resetCalls).toBe(1);

    getTracker().retryLocalData();
    expect(adapterState.loadCalls).toBe(2);
    view.unmount();
    expect(adapterState.disposeCalls).toBe(1);
  });

  it("builds the import preview from recorded snapshots before property valuations", () => {
    renderProvider();
    const source = getTracker().getBalanceImportSource();
    const { snapshots } = getDemoAssetTrackerData();
    const recorded = snapshots.filter((row) => row.accountId === "home");
    expect(recorded.length).toBeGreaterThan(0);
    expect(source.accounts.find((a) => a.id === "home")?.snapshots).toEqual(
      recorded,
    );
    expect(adapterState.operations).toEqual([]);
  });

  it("keeps browser exports and backup previews at the provider boundary", async () => {
    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:asset-tracker-test");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    renderProvider();

    await getTracker().downloadBackup();
    getTracker().exportCsv();
    getTracker().exportTaxEstimate();
    const preview = await getTracker().previewBackup({
      text: async () =>
        JSON.stringify(createAssetTrackerBackup(getDemoAssetTrackerData())),
    } as File);

    expect(preview.backup).toBeDefined();
    expect(adapterState.apiCalls).toEqual(["load", "load"]);
    expect(createObjectUrl).toHaveBeenCalledTimes(3);
    expect(revokeObjectUrl).toHaveBeenCalledTimes(3);
    expect(click).toHaveBeenCalledTimes(3);
  });

  it("derives NI evidence without saving forecasts", () => {
    renderProvider();
    const view = getTracker();
    expect(view.pensionEvidence()).toEqual([]);
    expect(adapterState.operations).toEqual([]);
  });

  it("separates the demo household’s financial performance from its property", () => {
    renderProvider();
    const groups = getTracker().investmentPerformance();
    const portfolio = groups.find(({ group }) => group === "financial");
    expect(portfolio?.points.length).toBeGreaterThan(1);
    expect(portfolio?.accountIds).toContain("vanguard-global-all-cap");
    expect(portfolio?.accountIds).not.toContain("home");
    expect(
      groups.find(({ group }) => group === "property")?.accountIds,
    ).toContain("home");
    expect(adapterState.operations).toEqual([]);
  });

  it("projects cash using the demo spending history without changing it", () => {
    renderProvider();
    const schedule = getTracker().cashSchedule("2026-01-01", 6);
    expect(schedule?.timeline.length).toBeGreaterThan(1);
    expect(schedule?.accounts.map((a) => a.id)).not.toContain("home");
    expect(adapterState.operations).toEqual([]);
  });

  it("selects an explicit stable field set", () => {
    renderProvider();
    const selectSettings = selectAssetTrackerFields(
      "baseCurrency",
      "inflation",
    );

    expect(selectSettings(getTracker())).toEqual({
      baseCurrency: "GBP",
      inflation: 0.025,
    });
  });

  it("rejects consumers mounted outside the project provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<CaptureTracker />)).toThrow(
      "useAssetTracker must be used within an AssetTrackerProvider",
    );
  });
});
