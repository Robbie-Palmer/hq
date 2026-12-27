import { promiseFromSync } from "ts-base/promises";
import { z } from "zod";
import {
  type AcceptHmrcImportInput,
  type AddCashFlowDecisionInput,
  type AddCommitmentInput,
  type AddDecisionInterpretationInput,
  type AddForecastAssumptionInput,
  type AddHouseholdMemberInput,
  type AddPlannedExpenditureInput,
  type AddPlanningChecklistItemInput,
  type AddRecurringFlowInput,
  type AdoptDecisionForecastInput,
  type AssetTrackerBackup,
  AssetTrackerCommandError,
  type AssetTrackerData,
  AssetTrackerDataSchema,
  applyAcceptHmrcImport,
  applyAddCashFlowDecision,
  applyAddCommitment,
  applyAddDecisionInterpretation,
  applyAddForecastAssumption,
  applyAddHouseholdMember,
  applyAddPlannedExpenditure,
  applyAddPlanningChecklistItem,
  applyAddRecurringFlow,
  applyAdoptDecisionForecast,
  applyClearAccountHistory,
  applyClearIncomeHistory,
  applyCloseAccount,
  applyCreateAccount,
  applyCreateDecisionRecord,
  applyCreateForecastAssumptionSet,
  applyCreatePlanningCase,
  applyDeleteCapitalFlow,
  applyDeleteForecastAssumption,
  applyDeleteFutureCashFlow,
  applyDeleteJobMoveScenario,
  applyDeletePlannedExpenditure,
  applyDeleteRecurringFlow,
  applyDeleteSalaryRecord,
  applyDeleteSnapshot,
  applyDuplicateJobMoveScenario,
  applyImportAccountHistory,
  applyImportIncomeHistory,
  applyImportSalaryHistory,
  applyMaterializeFlow,
  applyRecordActualCashFlow,
  applyRecordBalance,
  applyRecordDecisionObservation,
  applyRecordTransfer,
  applyRenameHouseholdMember,
  applyRevisitAdoptedDecision,
  applySaveConsultancyComparison,
  applySaveEmergencyFundPlan,
  applySaveJobMoveScenario,
  applySaveMortgageScenario,
  applySaveSalaryRecord,
  applySaveSpendingBaseline,
  applySaveTaxSetup,
  applySetAccountLiquidity,
  applySetAccountOwnership,
  applySetAccountWrapper,
  applySetActiveHouseholdScope,
  applySetBaseCurrency,
  applySetBirthMonth,
  applySetCashFlowDecisionStatus,
  applySetCommitmentStatus,
  applySetExpectedReturn,
  applySetInflation,
  applySetMortgageTerms,
  applySetNetWorthTarget,
  applySetPlanningChecklistItemStatus,
  applySetPropertyValueSelection,
  applySetStatePension,
  applySetWithdrawalRate,
  applyUpdateCashFlowDecision,
  applyVersionForecastAssumptionSet,
  buildRepository,
  type ClearAccountHistoryInput,
  type CloseAccountInput,
  type CreateAccountInput,
  type CreateDecisionRecordInput,
  type CreateForecastAssumptionSetInput,
  type CreatePlanningCaseInput,
  type DeleteCapitalFlowInput,
  type DeleteForecastAssumptionInput,
  type DeleteFutureCashFlowInput,
  type DeletePlannedExpenditureInput,
  type DeleteRecurringFlowInput,
  type DeleteSalaryRecordInput,
  type DeleteSnapshotInput,
  getEmptyData,
  type HouseholdScope,
  hasHousingRentAssumptions,
  hasPayrollSettings,
  hasPropertyProfiles,
  hasSameMonthRoleBreaks,
  hasSavedFiProjection,
  type ImportAccountHistoryInput,
  type ImportIncomeHistoryInput,
  type ImportSalaryHistoryInput,
  type JobMoveScenarioIdInput,
  type MaterializeFlowInput,
  parseAssetTrackerBackup,
  type RecordActualCashFlowInput,
  type RecordBalanceInput,
  type RecordDecisionObservationInput,
  type RecordTransferInput,
  type RenameHouseholdMemberInput,
  type RevisitAdoptedDecisionInput,
  type SaveConsultancyComparisonInput,
  type SaveEmergencyFundPlanInput,
  type SaveJobMoveScenarioInput,
  type SaveMortgageScenarioInput,
  type SaveSalaryRecordInput,
  type SaveSpendingBaselineInput,
  type SaveTaxSetupInput,
  type SetAccountLiquidityInput,
  type SetAccountOwnershipInput,
  type SetAccountWrapperInput,
  type SetBaseCurrencyInput,
  type SetBirthMonthInput,
  type SetCashFlowDecisionStatusInput,
  type SetCommitmentStatusInput,
  type SetExpectedReturnInput,
  type SetInflationInput,
  type SetMortgageTermsInput,
  type SetNetWorthTargetInput,
  type SetPlanningChecklistItemStatusInput,
  type SetPropertyValueSelectionInput,
  type SetStatePensionInput,
  type SetWithdrawalRateInput,
  type UpdateCashFlowDecisionInput,
  type VersionForecastAssumptionSetInput,
} from "@/personal-finance-app/domain";
import { todayIsoDate } from "@/personal-finance-app/lib/date";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib/demoData";
import {
  applyBalanceImport,
  type ReviewedBalances,
} from "../domain/balanceImport";
import {
  type FundScenarioEdit,
  saveFundScenarios,
} from "../domain/fundScenario";
import {
  applyCashAccount,
  type CashAccountEdit,
} from "../domain/householdCash";
import {
  applyRelationship,
  type RelationshipEdit,
} from "../domain/householdRelationship";
import {
  type HouseholdScenarioEdit,
  saveHouseholdScenario,
} from "../domain/householdScenarioEdit";
import { applyPositionEdit, type PositionEdit } from "../domain/positionEdits";
import {
  type PropertyEdit,
  savePropertyProfile,
} from "../domain/recordedProperties";
import {
  type RetirementPlanEdit,
  saveRetirementPlan,
} from "../domain/retirementPlan";
import { type SavingEdit, saveSavingScenario } from "../domain/savingScenario";

/**
 * The Asset Tracker API boundary. Every method is async and mirrors the
 * endpoint a Cloudflare Worker + PostgreSQL backend would expose
 * (POST /accounts, PUT /balances, ...), so swapping the local implementation
 * for an HTTP client is a drop-in change. While the site is statically
 * generated, the "backend" is the same domain commands run against browser
 * storage.
 */
export interface AssetTrackerApi {
  saveHouseholdScenario(edit: HouseholdScenarioEdit): Promise<AssetTrackerData>;
  saveSavingScenario(edit: SavingEdit): Promise<AssetTrackerData>;
  saveFundScenarios(edit: FundScenarioEdit): Promise<AssetTrackerData>;
  saveRetirementDraft(edit: RetirementPlanEdit): Promise<AssetTrackerData>;
  load(): Promise<AssetTrackerLoadResult>;
  createAccount(input: CreateAccountInput): Promise<AssetTrackerData>;
  mergeAccountBalances(input: ReviewedBalances): Promise<AssetTrackerData>;
  recordBalance(input: RecordBalanceInput): Promise<AssetTrackerData>;
  recordTransfer(input: RecordTransferInput): Promise<AssetTrackerData>;
  closeAccount(input: CloseAccountInput): Promise<AssetTrackerData>;
  clearAccountHistory(
    input: ClearAccountHistoryInput,
  ): Promise<AssetTrackerData>;
  deleteSnapshot(input: DeleteSnapshotInput): Promise<AssetTrackerData>;
  deleteCapitalFlow(input: DeleteCapitalFlowInput): Promise<AssetTrackerData>;
  importAccountHistory(
    input: ImportAccountHistoryInput,
  ): Promise<AssetTrackerData>;
  importIncomeHistory(
    input: ImportIncomeHistoryInput,
  ): Promise<AssetTrackerData>;
  importSalaryHistory(
    input: ImportSalaryHistoryInput,
  ): Promise<AssetTrackerData>;
  acceptHmrcImport(input: AcceptHmrcImportInput): Promise<AssetTrackerData>;
  saveSalaryRecord(input: SaveSalaryRecordInput): Promise<AssetTrackerData>;
  deleteSalaryRecord(input: DeleteSalaryRecordInput): Promise<AssetTrackerData>;
  saveTaxSetup(input: SaveTaxSetupInput): Promise<AssetTrackerData>;
  clearIncomeHistory(): Promise<AssetTrackerData>;
  addRecurringFlow(input: AddRecurringFlowInput): Promise<AssetTrackerData>;
  createPlanningCase(input: CreatePlanningCaseInput): Promise<AssetTrackerData>;
  addPlanningChecklistItem(
    input: AddPlanningChecklistItemInput,
  ): Promise<AssetTrackerData>;
  setPlanningChecklistItemStatus(
    input: SetPlanningChecklistItemStatusInput,
  ): Promise<AssetTrackerData>;
  addCommitment(input: AddCommitmentInput): Promise<AssetTrackerData>;
  addCashFlowDecision(
    input: AddCashFlowDecisionInput,
  ): Promise<AssetTrackerData>;
  updateCashFlowDecision(
    input: UpdateCashFlowDecisionInput,
  ): Promise<AssetTrackerData>;
  setCashFlowDecisionStatus(
    input: SetCashFlowDecisionStatusInput,
  ): Promise<AssetTrackerData>;
  setCommitmentStatus(
    input: SetCommitmentStatusInput,
  ): Promise<AssetTrackerData>;
  recordActualCashFlow(
    input: RecordActualCashFlowInput,
  ): Promise<AssetTrackerData>;
  deleteFutureCashFlow(
    input: DeleteFutureCashFlowInput,
  ): Promise<AssetTrackerData>;
  createForecastAssumptionSet(
    input: CreateForecastAssumptionSetInput,
  ): Promise<AssetTrackerData>;
  addForecastAssumption(
    input: AddForecastAssumptionInput,
  ): Promise<AssetTrackerData>;
  versionForecastAssumptionSet(
    input: VersionForecastAssumptionSetInput,
  ): Promise<AssetTrackerData>;
  deleteForecastAssumption(
    input: DeleteForecastAssumptionInput,
  ): Promise<AssetTrackerData>;
  addPlannedExpenditure(
    input: AddPlannedExpenditureInput,
  ): Promise<AssetTrackerData>;
  deleteRecurringFlow(
    input: DeleteRecurringFlowInput,
  ): Promise<AssetTrackerData>;
  deletePlannedExpenditure(
    input: DeletePlannedExpenditureInput,
  ): Promise<AssetTrackerData>;
  materializeFlow(input: MaterializeFlowInput): Promise<AssetTrackerData>;
  setExpectedReturn(input: SetExpectedReturnInput): Promise<AssetTrackerData>;
  setAccountWrapper(input: SetAccountWrapperInput): Promise<AssetTrackerData>;
  setAccountLiquidity(
    input: SetAccountLiquidityInput,
  ): Promise<AssetTrackerData>;
  setPropertyProfile(edit: PropertyEdit): Promise<AssetTrackerData>;
  setMortgageTerms(input: SetMortgageTermsInput): Promise<AssetTrackerData>;
  setPropertyValueSelection(
    input: SetPropertyValueSelectionInput,
  ): Promise<AssetTrackerData>;
  setBaseCurrency(input: SetBaseCurrencyInput): Promise<AssetTrackerData>;
  setInflation(input: SetInflationInput): Promise<AssetTrackerData>;
  setNetWorthTarget(input: SetNetWorthTargetInput): Promise<AssetTrackerData>;
  setWithdrawalRate(input: SetWithdrawalRateInput): Promise<AssetTrackerData>;
  saveMortgageScenario(
    input: SaveMortgageScenarioInput,
  ): Promise<AssetTrackerData>;
  createDecisionRecord(
    input: CreateDecisionRecordInput,
  ): Promise<AssetTrackerData>;
  adoptDecisionForecast(
    input: AdoptDecisionForecastInput,
  ): Promise<AssetTrackerData>;
  revisitAdoptedDecision(
    input: RevisitAdoptedDecisionInput,
  ): Promise<AssetTrackerData>;
  recordDecisionObservation(
    input: RecordDecisionObservationInput,
  ): Promise<AssetTrackerData>;
  addDecisionInterpretation(
    input: AddDecisionInterpretationInput,
  ): Promise<AssetTrackerData>;
  savePosition(input: PositionEdit): Promise<AssetTrackerData>;
  saveEmergencyFundPlan(
    input: SaveEmergencyFundPlanInput,
  ): Promise<AssetTrackerData>;
  saveSpendingBaseline(
    input: SaveSpendingBaselineInput,
  ): Promise<AssetTrackerData>;
  saveConsultancyComparison(
    input: SaveConsultancyComparisonInput,
  ): Promise<AssetTrackerData>;
  saveJobMoveScenario(
    input: SaveJobMoveScenarioInput,
  ): Promise<AssetTrackerData>;
  duplicateJobMoveScenario(
    input: JobMoveScenarioIdInput,
  ): Promise<AssetTrackerData>;
  deleteJobMoveScenario(
    input: JobMoveScenarioIdInput,
  ): Promise<AssetTrackerData>;
  addHouseholdMember(input: AddHouseholdMemberInput): Promise<AssetTrackerData>;
  renameHouseholdMember(
    input: RenameHouseholdMemberInput,
  ): Promise<AssetTrackerData>;
  setDefaultCashAccount(input: CashAccountEdit): Promise<AssetTrackerData>;
  setHouseholdRelationship(input: RelationshipEdit): Promise<AssetTrackerData>;
  setStatePension(input: SetStatePensionInput): Promise<AssetTrackerData>;
  setBirthMonth(input: SetBirthMonthInput): Promise<AssetTrackerData>;
  setActiveHouseholdScope(scope: HouseholdScope): Promise<AssetTrackerData>;
  setAccountOwnership(
    input: SetAccountOwnershipInput,
  ): Promise<AssetTrackerData>;
  importData(raw: unknown): Promise<AssetTrackerData>;
  restoreBackup(backup: AssetTrackerBackup): Promise<AssetTrackerData>;
  clear(): Promise<AssetTrackerData>;
  reset(): Promise<AssetTrackerData>;
}

export type AssetTrackerLoadResult = {
  data: AssetTrackerData;
  /** True when the data carries the user's own changes rather than the pristine demo seed */
  persisted: boolean;
};

export const ASSET_TRACKER_STORAGE_KEY = workspaceKey(1);

const forecastStorageVersion = 4;
const retirementStorageVersion = 5;
const savingStorageVersion = 6;
const relationshipStorageVersion = 7;
const payrollStorageVersion = 8;
const scenarioStorageVersion = 9;
const fiStorageVersion = 10;
const propertyStorageVersion = 11;
const housingStrategyStorageVersion = 12;
const protectionStorageVersion = 13;
const fundStorageVersion = 14;
const latestStorageVersion = fundStorageVersion;

function workspaceKey(version: number) {
  return `assettracker:data:v${version}`;
}

function storedWorkspace(storage: Storage) {
  // Called under the shared lock even for replacements that skip parsing.
  // Later builds leave a marker in each retired slot, including the next one.
  if (storage.getItem(workspaceKey(latestStorageVersion + 1)) !== null) {
    throw new AssetTrackerStorageError(
      "A newer version of Asset Tracker owns this workspace. Reload before making changes.",
    );
  }
  for (let version = latestStorageVersion; version > 1; version--) {
    const raw = storage.getItem(workspaceKey(version));
    if (raw !== null) return { version, raw };
  }
  return { version: 1, raw: storage.getItem(ASSET_TRACKER_STORAGE_KEY) };
}

function requiredVersion(data: AssetTrackerData) {
  if (data.fundScenarios?.length) return fundStorageVersion;
  if (hasSameMonthRoleBreaks(data)) return protectionStorageVersion;
  if (hasHousingRentAssumptions(data)) return housingStrategyStorageVersion;
  if (hasPropertyProfiles(data)) return propertyStorageVersion;
  if (hasSavedFiProjection(data)) return fiStorageVersion;
  if (data.householdScenarios?.length) return scenarioStorageVersion;
  if (hasPayrollSettings(data)) return payrollStorageVersion;
  if (data.household.relationships?.length) return relationshipStorageVersion;
  if (data.savingScenarios?.length) return savingStorageVersion;
  if (data.retirementDraft) return retirementStorageVersion;
  if (data.household.members.some((member) => member.statePension))
    return forecastStorageVersion;
  if (data.positions?.length) return 3;
  if (data.incomeHistory.some((row) => row.memberId)) return 2;
  return 1;
}

const DEMO_FORMAT = "assettracker-local-demo-v1";
const DEMO_GENERATION_KEY = "assettracker:demo-generation";
const MEMBER_INCOME_FORMAT = "assettracker-local-member-income-v1";
const PROFILE_STORAGE_FORMAT = "assettracker-local-profile-v1";

export class AssetTrackerStorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AssetTrackerStorageError";
  }
}

const NO_PENSION_CONTRIBUTION_MARKER =
  "assetTrackerConfirmedNoPensionContribution";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function restoreNoContribution(value: unknown): unknown {
  if (
    !isObject(value) ||
    value.arrangement !== "unknown" ||
    value[NO_PENSION_CONTRIBUTION_MARKER] !== true
  ) {
    return value;
  }
  const { [NO_PENSION_CONTRIBUTION_MARKER]: _marker, ...contribution } = value;
  return { ...contribution, arrangement: "none" };
}

function restoreStorageCompatibility(value: unknown): unknown {
  if (!isObject(value) || !Array.isArray(value.salaryHistory)) return value;
  return {
    ...value,
    salaryHistory: value.salaryHistory.map((record) =>
      isObject(record)
        ? {
            ...record,
            employeePension: restoreNoContribution(record.employeePension),
            employerPension: restoreNoContribution(record.employerPension),
          }
        : record,
    ),
  };
}

function storeNoContribution(
  contribution:
    | AssetTrackerData["salaryHistory"][number]["employeePension"]
    | undefined,
) {
  return contribution?.arrangement === "none"
    ? {
        ...contribution,
        arrangement: "unknown" as const,
        [NO_PENSION_CONTRIBUTION_MARKER]: true,
      }
    : contribution;
}

function storageCompatibleData(data: AssetTrackerData): unknown {
  const stored = {
    ...data,
    salaryHistory: data.salaryHistory.map((record) => ({
      ...record,
      employeePension: storeNoContribution(record.employeePension),
      employerPension: storeNoContribution(record.employerPension),
    })),
  };
  // Earlier readers collapse same-day receipts and discard their member IDs.
  if (data.incomeHistory.some((row) => row.memberId))
    return { format: MEMBER_INCOME_FORMAT, data: stored };
  // Older readers strip birth months on any write. Require a profile-aware
  // reader only while the working copy contains this field.
  return data.household.members.some((member) => member.birthMonth)
    ? { format: PROFILE_STORAGE_FORMAT, data: stored }
    : stored;
}

function parseStored(raw: string): AssetTrackerLoadResult {
  const value: unknown = JSON.parse(raw);
  if (isObject(value) && value.format === DEMO_FORMAT) {
    const localDatasetId = z.uuid().parse(value.localDatasetId);
    return {
      data: { ...getDemoAssetTrackerData(), localDatasetId },
      persisted: false,
    };
  }
  return { data: parseWorkspace(value), persisted: true };
}

function parseWorkspace(value: unknown): AssetTrackerData {
  const dataToRead =
    isObject(value) &&
    (value.format === PROFILE_STORAGE_FORMAT ||
      value.format === MEMBER_INCOME_FORMAT)
      ? value.data
      : value;
  const parsed = AssetTrackerDataSchema.parse(
    restoreStorageCompatibility(dataToRead),
  );
  // Repair duplicate dates only for the original one-row-per-date format.
  if (parsed.incomeHistory.some((row) => row.memberId)) {
    buildRepository(parsed);
    return parsed;
  }
  const incomeByDate = new Map(
    parsed.incomeHistory.map((record) => [record.date, record]),
  );
  // Earlier/hand-edited data may contain duplicate period ends. Keep the last
  // value so one bad series cannot hide the user's otherwise valid portfolio.
  const data =
    incomeByDate.size === parsed.incomeHistory.length
      ? parsed
      : {
          ...parsed,
          incomeHistory: Array.from(incomeByDate.values()).sort((a, b) =>
            a.date.localeCompare(b.date),
          ),
        };
  buildRepository(data); // referential integrity (duplicate IDs, orphan snapshots)
  return data;
}

// Older tabs can restore, clear or reset without reading their workspace.
// Retire old copies only once the newest version is durable.
function writeWorkspace(storage: Storage, value: unknown, version: number) {
  // commit uses the shared lock when available. Block its unlocked fallback
  // for upgrades and subsequent writes, even if this edit has no forecast.
  if (version >= forecastStorageVersion && !globalThis.navigator?.locks) {
    throw new AssetTrackerCommandError(
      "SNAPSHOT_LOCK_UNAVAILABLE",
      "Saving or restoring this workspace requires a browser with Web Locks. No data was changed.",
    );
  }
  storage.setItem(workspaceKey(version), JSON.stringify(value));
  for (let older = version - 1; older >= 1; older--) {
    const key = workspaceKey(older);
    try {
      storage.setItem(
        key,
        JSON.stringify({ format: `assettracker-moved-to-v${version}` }),
      );
    } catch {
      storage.removeItem(key);
    }
  }
}

// Share the original lock name across all storage versions. Serialize the
// entire read/modify/write operation, including edits and backup restores.
function commit(operation: () => AssetTrackerData, requireLock = false) {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(ASSET_TRACKER_STORAGE_KEY, operation);
  if (requireLock)
    return Promise.reject(
      new AssetTrackerCommandError(
        "SNAPSHOT_LOCK_UNAVAILABLE",
        "Saving property details, loans, equity, reviewed balances, income history, tax wrappers, birth months, State Pension forecasts, retirement plans, household timelines, saving scenarios, default cash accounts, relationships or consultancy comparisons requires a browser with Web Locks.",
      ),
    );
  return promiseFromSync(operation);
}

export function createLocalAssetTrackerApi(storage: Storage): AssetTrackerApi {
  const currentDate = () => todayIsoDate();
  function readLocalData(): AssetTrackerLoadResult {
    let raw: string | null;
    try {
      raw = storedWorkspace(storage).raw;
      if (raw === null) {
        const localDatasetId = storage.getItem(DEMO_GENERATION_KEY);
        const demo = getDemoAssetTrackerData();
        return {
          data: localDatasetId ? { ...demo, localDatasetId } : demo,
          persisted: false,
        };
      }
    } catch (cause) {
      if (cause instanceof AssetTrackerStorageError) throw cause;
      throw new AssetTrackerStorageError("Browser storage could not be read", {
        cause,
      });
    }
    return parseStored(raw);
  }

  function write(data: AssetTrackerData): AssetTrackerData {
    const parsed = AssetTrackerDataSchema.parse(data);
    buildRepository(parsed);
    try {
      const version = Math.max(
        requiredVersion(parsed),
        storedWorkspace(storage).version,
      );
      writeWorkspace(storage, storageCompatibleData(parsed), version);
    } catch (cause) {
      if (
        cause instanceof AssetTrackerCommandError ||
        cause instanceof AssetTrackerStorageError
      )
        throw cause;
      throw new AssetTrackerStorageError(
        "Browser storage could not be written",
        {
          cause,
        },
      );
    }
    return parsed;
  }

  function current(): AssetTrackerData {
    return readLocalData().data;
  }

  // Replace the generation in the same storage write as the new data.
  // A backup can reproduce every visible account attribute, including its ID.
  function replaceDataset(data: AssetTrackerData) {
    return write({ ...data, localDatasetId: globalThis.crypto.randomUUID() });
  }

  return {
    load() {
      return promiseFromSync(readLocalData);
    },
    saveHouseholdScenario(edit) {
      return commit(() => write(saveHouseholdScenario(current(), edit)), true);
    },
    saveSavingScenario(edit) {
      return commit(() => write(saveSavingScenario(current(), edit)), true);
    },
    saveFundScenarios(edit) {
      return commit(() => write(saveFundScenarios(current(), edit)), true);
    },
    saveRetirementDraft(edit) {
      return commit(() => write(saveRetirementPlan(current(), edit)), true);
    },
    createAccount(input) {
      return commit(() => {
        const { data } = applyCreateAccount(current(), input, currentDate());
        return data.localDatasetId ? write(data) : replaceDataset(data);
      });
    },
    mergeAccountBalances(input) {
      return commit(() => write(applyBalanceImport(current(), input)), true);
    },
    recordBalance(input) {
      return commit(
        () => write(applyRecordBalance(current(), input)),
        input.reviewedAccountKey !== undefined,
      );
    },
    recordTransfer(input) {
      return commit(() => write(applyRecordTransfer(current(), input)));
    },
    closeAccount(input) {
      return commit(() => write(applyCloseAccount(current(), input)));
    },
    clearAccountHistory(input) {
      return commit(() => write(applyClearAccountHistory(current(), input)));
    },
    deleteSnapshot(input) {
      return commit(() => write(applyDeleteSnapshot(current(), input)));
    },
    deleteCapitalFlow(input) {
      return commit(() => write(applyDeleteCapitalFlow(current(), input)));
    },
    importAccountHistory(input) {
      return commit(() => write(applyImportAccountHistory(current(), input)));
    },
    importIncomeHistory(input) {
      return commit(
        () => write(applyImportIncomeHistory(current(), input)),
        true,
      );
    },
    importSalaryHistory(input) {
      return commit(() => {
        const data = current();
        return write({
          ...data,
          salaryHistory: applyImportSalaryHistory(data.salaryHistory, input),
        });
      });
    },
    acceptHmrcImport(input) {
      return commit(() => {
        const data = current();
        const accepted = applyAcceptHmrcImport(
          data.hmrcEmploymentObservations ?? [],
          data.hmrcEmploymentLabels ?? [],
          input,
          () => globalThis.crypto.randomUUID(),
          new Date().toISOString(),
        );
        return write({
          ...data,
          hmrcEmploymentObservations: accepted.observations,
          hmrcEmploymentLabels: accepted.labels,
        });
      });
    },
    saveSalaryRecord(input) {
      return commit(() => {
        const data = current();
        return write({
          ...data,
          salaryHistory: applySaveSalaryRecord(
            data.salaryHistory,
            input,
            `salary-${globalThis.crypto.randomUUID()}`,
            new Date().toISOString(),
          ),
        });
      });
    },
    deleteSalaryRecord(input) {
      return commit(() => {
        const data = current();
        return write({
          ...data,
          salaryHistory: applyDeleteSalaryRecord(data.salaryHistory, input),
        });
      });
    },
    saveTaxSetup(input) {
      return commit(() => write(applySaveTaxSetup(current(), input)));
    },
    clearIncomeHistory() {
      return commit(() => write(applyClearIncomeHistory(current())), true);
    },
    addRecurringFlow(input) {
      return commit(() =>
        write(applyAddRecurringFlow(current(), input, currentDate())),
      );
    },
    createPlanningCase(input) {
      return commit(() => write(applyCreatePlanningCase(current(), input)));
    },
    addPlanningChecklistItem(input) {
      return commit(() =>
        write(
          applyAddPlanningChecklistItem(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    setPlanningChecklistItemStatus(input) {
      return commit(() =>
        write(
          applySetPlanningChecklistItemStatus(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    addCommitment(input) {
      return commit(() =>
        write(applyAddCommitment(current(), input, currentDate())),
      );
    },
    addCashFlowDecision(input) {
      return commit(() =>
        write(applyAddCashFlowDecision(current(), input, currentDate())),
      );
    },
    updateCashFlowDecision(input) {
      return commit(() =>
        write(applyUpdateCashFlowDecision(current(), input, currentDate())),
      );
    },
    setCashFlowDecisionStatus(input) {
      return commit(() =>
        write(applySetCashFlowDecisionStatus(current(), input)),
      );
    },
    setCommitmentStatus(input) {
      return commit(() => write(applySetCommitmentStatus(current(), input)));
    },
    recordActualCashFlow(input) {
      return commit(() =>
        write(applyRecordActualCashFlow(current(), input, currentDate())),
      );
    },
    deleteFutureCashFlow(input) {
      return commit(() => write(applyDeleteFutureCashFlow(current(), input)));
    },
    createForecastAssumptionSet(input) {
      return commit(() =>
        write(
          applyCreateForecastAssumptionSet(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    addForecastAssumption(input) {
      return commit(() => write(applyAddForecastAssumption(current(), input)));
    },
    versionForecastAssumptionSet(input) {
      return commit(() =>
        write(
          applyVersionForecastAssumptionSet(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    deleteForecastAssumption(input) {
      return commit(() =>
        write(applyDeleteForecastAssumption(current(), input)),
      );
    },
    addPlannedExpenditure(input) {
      return commit(() =>
        write(applyAddPlannedExpenditure(current(), input, currentDate())),
      );
    },
    deleteRecurringFlow(input) {
      return commit(() => write(applyDeleteRecurringFlow(current(), input)));
    },
    deletePlannedExpenditure(input) {
      return commit(() =>
        write(applyDeletePlannedExpenditure(current(), input)),
      );
    },
    materializeFlow(input) {
      return commit(() => write(applyMaterializeFlow(current(), input)));
    },
    setExpectedReturn(input) {
      return commit(() => write(applySetExpectedReturn(current(), input)));
    },
    setAccountWrapper(input) {
      return commit(
        () => write(applySetAccountWrapper(current(), input)),
        true,
      );
    },
    setAccountLiquidity(input) {
      return commit(() => write(applySetAccountLiquidity(current(), input)));
    },
    setPropertyProfile(edit) {
      return commit(
        () => write(savePropertyProfile(current(), edit, currentDate())),
        true,
      );
    },
    setMortgageTerms(input) {
      return commit(() => write(applySetMortgageTerms(current(), input)));
    },
    setPropertyValueSelection(input) {
      return commit(() =>
        write(applySetPropertyValueSelection(current(), input)),
      );
    },
    setBaseCurrency(input) {
      return commit(() => write(applySetBaseCurrency(current(), input)));
    },
    setInflation(input) {
      return commit(() => write(applySetInflation(current(), input)));
    },
    setNetWorthTarget(input) {
      return commit(() => write(applySetNetWorthTarget(current(), input)));
    },
    setWithdrawalRate(input) {
      return commit(() => write(applySetWithdrawalRate(current(), input)));
    },
    saveMortgageScenario(input) {
      return commit(() =>
        write(applySaveMortgageScenario(current(), input, currentDate())),
      );
    },
    createDecisionRecord(input) {
      return commit(() =>
        write(
          applyCreateDecisionRecord(current(), input, new Date().toISOString()),
        ),
      );
    },
    adoptDecisionForecast(input) {
      return commit(() =>
        write(
          applyAdoptDecisionForecast(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    revisitAdoptedDecision(input) {
      return commit(() =>
        write(
          applyRevisitAdoptedDecision(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    recordDecisionObservation(input) {
      return commit(() =>
        write(
          applyRecordDecisionObservation(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    addDecisionInterpretation(input) {
      return commit(() =>
        write(
          applyAddDecisionInterpretation(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    savePosition(input) {
      return commit(() => write(applyPositionEdit(current(), input)), true);
    },
    saveEmergencyFundPlan(input) {
      return commit(() =>
        write(
          applySaveEmergencyFundPlan(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    saveSpendingBaseline(input) {
      return commit(() =>
        write(
          applySaveSpendingBaseline(current(), input, new Date().toISOString()),
        ),
      );
    },
    saveConsultancyComparison(input) {
      return commit(
        () =>
          write(
            applySaveConsultancyComparison(
              current(),
              input,
              new Date().toISOString(),
            ),
          ),
        true,
      );
    },
    saveJobMoveScenario(input) {
      return commit(() =>
        write(
          applySaveJobMoveScenario(current(), input, new Date().toISOString()),
        ),
      );
    },
    duplicateJobMoveScenario(input) {
      return commit(() =>
        write(
          applyDuplicateJobMoveScenario(
            current(),
            input,
            new Date().toISOString(),
          ),
        ),
      );
    },
    deleteJobMoveScenario(input) {
      return commit(() => write(applyDeleteJobMoveScenario(current(), input)));
    },
    addHouseholdMember(input) {
      return commit(() => write(applyAddHouseholdMember(current(), input)));
    },
    renameHouseholdMember(input) {
      return commit(() => write(applyRenameHouseholdMember(current(), input)));
    },
    setDefaultCashAccount(input) {
      return commit(() => write(applyCashAccount(current(), input)), true);
    },
    setHouseholdRelationship(input) {
      return commit(() => write(applyRelationship(current(), input)), true);
    },
    setStatePension(input) {
      return commit(
        () => write(applySetStatePension(current(), input, currentDate())),
        true,
      );
    },
    setBirthMonth(input) {
      return commit(
        () => write(applySetBirthMonth(current(), input, currentDate())),
        true,
      );
    },
    setActiveHouseholdScope(scope) {
      return commit(() =>
        write(applySetActiveHouseholdScope(current(), scope)),
      );
    },
    setAccountOwnership(input) {
      return commit(() => write(applySetAccountOwnership(current(), input)));
    },
    importData(raw) {
      return commit(() => replaceDataset(AssetTrackerDataSchema.parse(raw)));
    },
    restoreBackup(raw) {
      return commit(() => replaceDataset(parseAssetTrackerBackup(raw).data));
    },
    clear() {
      return commit(() => replaceDataset(getEmptyData()));
    },
    reset() {
      return commit(() => {
        const localDatasetId = globalThis.crypto.randomUUID();
        const { version } = storedWorkspace(storage);
        if (version > 1) {
          writeWorkspace(
            storage,
            { format: DEMO_FORMAT, localDatasetId },
            version,
          );
        } else {
          // The new demo identity only takes effect once removal succeeds.
          storage.setItem(DEMO_GENERATION_KEY, localDatasetId);
          storage.removeItem(ASSET_TRACKER_STORAGE_KEY);
        }
        return { ...getDemoAssetTrackerData(), localDatasetId };
      });
    },
  };
}
