import type { HousingValue } from "finance-housing-indices/browser";
import { settle, sumAmounts } from "finance-money";
import {
  type Account,
  type AccountId,
  accountLiquidity,
  isLiability,
} from "./account";
import {
  type AssetTrackerData,
  AssetTrackerDataError,
  AssetTrackerDataSchema,
} from "./assetTrackerData";
import type { BalanceSnapshot } from "./balanceSnapshot";
import {
  type AccountOwnershipRecord,
  type CompanyEquityValuation,
  type EntityObligation,
  type EntityTransfer,
  type FinancialEntityRecord,
  migrateLegacyBusinessWealth,
  type ShareOwnershipInterest,
  validateBusinessWealth,
} from "./businessWealth";
import { type CapitalFlow, capitalFlowKind } from "./capitalFlow";
import type { FinancialDecisionRecord } from "./decisionRecord";
import type { EmergencyFundPlan } from "./emergencyFund";
import type { ForecastAssumptionSet } from "./forecastAssumption";
import {
  type FutureCashFlow,
  forecastCashFlowAccountId,
  futureCashFlowForecastItems,
  futureCashFlowStageAccountId,
  type PlanningCase,
} from "./futureCashFlow";
import {
  type HmrcEmploymentLabel,
  type HmrcEmploymentObservation,
  validateHmrcObservationHistory,
} from "./hmrcStaticImport";
import {
  incomeOwner,
  migrateHouseholdOwnership,
  validateHouseholdOwnership,
} from "./household";
import type { IncomeRecord } from "./incomeRecord";
import type { JobMoveScenario } from "./jobMoveScenario";
import type { MortgageScenario } from "./mortgageCalculator";
import type { PlannedExpenditure } from "./plannedExpenditure";
import { validateAssetTrackerPlanningCaseChecklist } from "./planningChecklist";
import { lifetimeIsaAccessDate } from "./profileAge";
import type { PropertyComparableSearchDefinition } from "./propertyComparables";
import type { PropertyIndexHistoryDefinition } from "./propertyIndexHistory";
import type { RecurringFlow } from "./recurringFlow";
import type { RetirementPlan } from "./retirementPlan";
import { compareAcceptedAt, type SalaryHistoryRecord } from "./salaryHistory";
import type { SpendingBaseline } from "./spendingBaseline";
import type { Transfer } from "./transfer";
import type {
  ExchangeRateObservation,
  HoldingObservation,
  Instrument,
  PriceObservation,
} from "./valuation";

export interface AssetTrackerRepository {
  accounts: Map<AccountId, Account>;
  snapshots: BalanceSnapshot[];
  capitalFlows: CapitalFlow[];
  incomeHistory: IncomeRecord[];
  household?: AssetTrackerData["household"];
  retirementDraft?: RetirementPlan;
  incomeContext?: {
    receipts: IncomeRecord[];
    ownership: AssetTrackerData["ownership"]["accounts"];
    names: Map<string, string>;
  };
  salaryHistory: SalaryHistoryRecord[];
  hmrcEmploymentObservations: HmrcEmploymentObservation[];
  hmrcEmploymentLabels: HmrcEmploymentLabel[];
  jobMoveScenarios: JobMoveScenario[];
  transfers: Transfer[];
  recurringFlows: RecurringFlow[];
  plannedExpenditures: PlannedExpenditure[];
  planningCases: PlanningCase[];
  futureCashFlows: FutureCashFlow[];
  forecastAssumptionSets: ForecastAssumptionSet[];
  spendingBaselines: SpendingBaseline[];
  emergencyFundPlans: EmergencyFundPlan[];
  mortgageScenarios: MortgageScenario[];
  decisionRecords: FinancialDecisionRecord[];
  propertyComparableSearches: PropertyComparableSearchDefinition[];
  propertyIndexHistories: PropertyIndexHistoryDefinition[];
  selectedPropertyValues: Map<AccountId, HousingValue>;
  instruments: Map<string, Instrument>;
  holdingObservations: HoldingObservation[];
  priceObservations: PriceObservation[];
  exchangeRateObservations: ExchangeRateObservation[];
  financialEntities: FinancialEntityRecord[];
  accountOwnerships: AccountOwnershipRecord[];
  shareOwnershipInterests: ShareOwnershipInterest[];
  entityObligations: EntityObligation[];
  entityTransfers: EntityTransfer[];
  companyEquityValuations: CompanyEquityValuation[];
  settings: AssetTrackerData["settings"];
}

/** A persisted blank slate, distinct from the demo seed. */
export function getEmptyData(): AssetTrackerData {
  return AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
}

function indexAccounts({
  accounts,
  household,
  ownership,
}: AssetTrackerData): Map<AccountId, Account> {
  const byId = new Map<AccountId, Account>();
  for (const account of accounts) {
    const existing = byId.get(account.id);
    if (existing) {
      throw new AssetTrackerDataError(
        `Duplicate account ID "${account.id}": "${existing.name}" and "${account.name}" both use the same ID`,
      );
    }
    byId.set(
      account.id,
      account.taxWrapper === "lifetime-isa"
        ? {
            ...account,
            lifetimeIsaAccessDate: lifetimeIsaAccessDate(
              household,
              ownership.accounts[account.id],
            ),
          }
        : account,
    );
  }
  return byId;
}

function assertKnownAccount(
  accounts: ReadonlyMap<AccountId, Account>,
  accountId: AccountId | undefined,
  referrer: string,
): void {
  if (accountId != null && !accounts.has(accountId)) {
    throw new AssetTrackerDataError(
      `${referrer} references unknown account "${accountId}"`,
    );
  }
}

function assertUniqueAccountDates(
  records: ReadonlyArray<{ accountId: AccountId; date: string }>,
  label: string,
): void {
  const seen = new Set<string>();
  for (const record of records) {
    const key = `${record.accountId}\0${record.date}`;
    if (seen.has(key)) {
      throw new AssetTrackerDataError(
        `Duplicate ${label} for account "${record.accountId}" on ${record.date}`,
      );
    }
    seen.add(key);
  }
}

function assertUniqueCapitalFlows(records: readonly CapitalFlow[]): void {
  const seen = new Set<string>();
  for (const record of records) {
    const key = `${record.accountId}\0${record.date}\0${capitalFlowKind(record)}`;
    if (seen.has(key)) {
      const label =
        capitalFlowKind(record) === "personalSaving"
          ? "capital flow"
          : `${capitalFlowKind(record)} capital flow`;
      throw new AssetTrackerDataError(
        `Duplicate ${label} for account "${record.accountId}" on ${record.date}`,
      );
    }
    seen.add(key);
  }
}

function assertValidCorrections<
  T extends {
    id: string;
    acceptedAt: string;
    correctsId?: string;
  },
>(
  records: readonly T[],
  label: string,
  seriesKey: (record: T) => string,
): void {
  const byId = new Map(records.map((record) => [record.id, record]));
  for (const record of records) {
    if (record.correctsId == null) continue;
    const corrected = byId.get(record.correctsId);
    if (corrected == null) {
      throw new AssetTrackerDataError(
        `${label} observation "${record.id}" corrects unknown ${label.toLowerCase()} observation "${record.correctsId}"`,
      );
    }
    if (seriesKey(record) !== seriesKey(corrected)) {
      throw new AssetTrackerDataError(
        `${label} observation "${record.id}" must correct the same series`,
      );
    }
    if (compareAcceptedAt(record.acceptedAt, corrected.acceptedAt) <= 0) {
      throw new AssetTrackerDataError(
        `${label} correction "${record.id}" must be accepted after "${record.correctsId}"`,
      );
    }
  }
}

// Scope before combining receipts. Saved data and backups keep each person's rows.
function incomePeriods(data: AssetTrackerData): IncomeRecord[] {
  const members = new Set(data.household.members.map((member) => member.id));
  const groups = new Map<string, [IncomeRecord, ...IncomeRecord[]]>();
  for (const row of data.incomeHistory) {
    const group = groups.get(row.date);
    if (group) group.push(row);
    else groups.set(row.date, [row]);
  }
  return Array.from(groups.values(), (rows) => {
    validateIncomeOwners(data, rows, members);
    return rows.length === 1 ? rows[0] : combineIncome(rows);
  }).sort((a, b) => a.date.localeCompare(b.date));
}

function validateIncomeOwners(
  data: AssetTrackerData,
  rows: readonly IncomeRecord[],
  members: ReadonlySet<string>,
) {
  const seen = new Set<string>();
  for (const row of rows) {
    const owner = incomeOwner(data, row);
    if (owner.kind === "shared") {
      if (rows.length > 1)
        throw new AssetTrackerDataError(
          `Shared income overlaps another record on ${row.date}`,
        );
      return;
    }
    if (!members.has(owner.memberId))
      throw new AssetTrackerDataError(
        "Income belongs to an unknown household member",
      );
    if (seen.has(owner.memberId))
      throw new AssetTrackerDataError(`Duplicate income record on ${row.date}`);
    seen.add(owner.memberId);
  }
}

function combineIncome(
  rows: readonly [IncomeRecord, ...IncomeRecord[]],
): IncomeRecord {
  const { date, currency } = rows[0];
  if (rows.some((row) => row.currency !== currency))
    throw new AssetTrackerDataError(
      "Use the same currency for household income on the same date",
    );
  return {
    date,
    currency,
    amount: settle(sumAmounts(...rows.map((row) => row.amount))),
  };
}

function validateSalaryHistory(records: readonly SalaryHistoryRecord[]): void {
  const byId = new Map(records.map((record) => [record.id, record]));
  if (byId.size !== records.length) {
    throw new AssetTrackerDataError("Salary history IDs must be unique");
  }
  const corrected = new Set<string>();
  for (const record of records) {
    if (record.correctsId == null) continue;
    const prior = byId.get(record.correctsId);
    if (prior == null) {
      throw new AssetTrackerDataError(
        `Salary record "${record.id}" corrects unknown record "${record.correctsId}"`,
      );
    }
    if (corrected.has(record.correctsId)) {
      throw new AssetTrackerDataError(
        `Salary record "${record.correctsId}" has more than one correction`,
      );
    }
    if (compareAcceptedAt(record.acceptedAt, prior.acceptedAt) <= 0) {
      throw new AssetTrackerDataError(
        `Salary correction "${record.id}" must be accepted after "${record.correctsId}"`,
      );
    }
    corrected.add(record.correctsId);
  }
}

function validateRecurringFlowReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  for (const flow of data.recurringFlows) {
    assertKnownAccount(
      accounts,
      flow.fromAccountId,
      `Recurring flow "${flow.name}"`,
    );
    assertKnownAccount(
      accounts,
      flow.toAccountId,
      `Recurring flow "${flow.name}"`,
    );
    const source =
      flow.fromAccountId == null ? null : accounts.get(flow.fromAccountId);
    const destination =
      flow.toAccountId == null ? null : accounts.get(flow.toAccountId);
    if (source != null && flow.currency !== source.currency) {
      throw new AssetTrackerDataError(
        `Recurring flow "${flow.name}" must use its source account currency`,
      );
    }
    const needsConversion =
      destination != null && flow.currency !== destination.currency;
    if (needsConversion && flow.conversion == null) {
      throw new AssetTrackerDataError(
        `Recurring flow "${flow.name}" needs a currency conversion`,
      );
    }
    if (
      flow.conversion != null &&
      flow.conversion.received.currency !== destination?.currency
    ) {
      throw new AssetTrackerDataError(
        `Recurring flow "${flow.name}" must receive the destination account currency`,
      );
    }
  }
}

function validateCoreReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  assertUniqueAccountDates(data.snapshots, "snapshot");
  assertUniqueCapitalFlows(data.capitalFlows);
  validateSalaryHistory(data.salaryHistory);
  for (const account of data.accounts) {
    assertKnownAccount(
      accounts,
      account.linkedAccountId,
      `Account "${account.id}"`,
    );
  }
  for (const snapshot of data.snapshots) {
    assertKnownAccount(
      accounts,
      snapshot.accountId,
      `Snapshot on date ${snapshot.date}`,
    );
  }
  for (const capitalFlow of data.capitalFlows) {
    assertKnownAccount(
      accounts,
      capitalFlow.accountId,
      `Capital flow on date ${capitalFlow.date}`,
    );
  }
  for (const transfer of data.transfers) {
    assertKnownAccount(
      accounts,
      transfer.fromAccountId,
      `Transfer "${transfer.id}"`,
    );
    assertKnownAccount(
      accounts,
      transfer.toAccountId,
      `Transfer "${transfer.id}"`,
    );
  }
  validateRecurringFlowReferences(data, accounts);
}

function validatePlannedExpenditureReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  for (const expenditure of data.plannedExpenditures) {
    assertKnownAccount(
      accounts,
      expenditure.fromAccountId,
      `Planned expenditure "${expenditure.name}"`,
    );
    const source = accounts.get(expenditure.fromAccountId);
    if (
      source != null &&
      (source.closedAt != null ||
        isLiability(source.assetType) ||
        accountLiquidity(source) === "illiquid")
    ) {
      throw new AssetTrackerDataError(
        `Planned expenditure "${expenditure.name}" references ineligible account "${expenditure.fromAccountId}"`,
      );
    }
  }
}

function indexPlanningCases(data: AssetTrackerData): Set<string> {
  const ids = new Set<string>();
  for (const planningCase of data.planningCases) {
    if (ids.has(planningCase.id)) {
      throw new AssetTrackerDataError(
        `Duplicate planning case ID "${planningCase.id}"`,
      );
    }
    ids.add(planningCase.id);
  }
  return ids;
}

function validateFutureCashFlowStages(
  record: FutureCashFlow,
  accounts: Map<AccountId, Account>,
): void {
  const stageIds = new Set<string>();
  const actualIds = new Set<string>();
  for (const stage of record.stages) {
    const accountId = futureCashFlowStageAccountId(stage);
    assertKnownAccount(
      accounts,
      accountId,
      `Future cash flow "${record.name}"`,
    );
    if (accounts.get(accountId)?.currency !== record.currency) {
      throw new AssetTrackerDataError(
        `Future cash flow "${record.name}" must use the currency of account "${accountId}"`,
      );
    }
    if (stageIds.has(stage.id)) {
      throw new AssetTrackerDataError(
        `Future cash flow "${record.name}" has duplicate stage ID "${stage.id}"`,
      );
    }
    stageIds.add(stage.id);
    for (const actual of stage.actuals) {
      if (actualIds.has(actual.id)) {
        throw new AssetTrackerDataError(
          `Future cash flow "${record.name}" has duplicate actual cash flow ID "${actual.id}"`,
        );
      }
      actualIds.add(actual.id);
    }
  }
}

function indexFutureCashFlows(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
  planningCaseIds: ReadonlySet<string>,
): Map<string, FutureCashFlow> {
  const records = new Map<string, FutureCashFlow>();
  for (const record of data.futureCashFlows) {
    if (records.has(record.id)) {
      throw new AssetTrackerDataError(
        `Duplicate future cash flow ID "${record.id}"`,
      );
    }
    records.set(record.id, record);
    if (
      record.planningCaseId != null &&
      !planningCaseIds.has(record.planningCaseId)
    ) {
      throw new AssetTrackerDataError(
        `Future cash flow "${record.name}" references unknown planning case "${record.planningCaseId}"`,
      );
    }
    validateFutureCashFlowStages(record, accounts);
  }
  return records;
}

function validateDecisionReferences(
  records: ReadonlyMap<string, FutureCashFlow>,
): void {
  for (const record of records.values()) {
    if (record.kind !== "decision") continue;
    validateDecisionReferenceList(record, records, record.dependencyIds);
    validateDecisionReferenceList(record, records, record.alternativeToIds);
  }
}

function validateDecisionReferenceList(
  record: FutureCashFlow & { kind: "decision" },
  records: ReadonlyMap<string, FutureCashFlow>,
  referencedIds: readonly string[],
): void {
  for (const referencedId of referencedIds) {
    if (referencedId === record.id) {
      throw new AssetTrackerDataError(
        `Decision "${record.name}" cannot reference itself`,
      );
    }
    if (!records.has(referencedId)) {
      throw new AssetTrackerDataError(
        `Decision "${record.name}" references unknown future cash flow "${referencedId}"`,
      );
    }
  }
}

function validateForecastAccounts(
  records: readonly FutureCashFlow[],
  accounts: ReadonlyMap<AccountId, Account>,
): void {
  for (const forecast of futureCashFlowForecastItems(records)) {
    const accountId = forecastCashFlowAccountId(forecast);
    const account = accounts.get(accountId);
    if (
      account != null &&
      (account.closedAt != null ||
        isLiability(account.assetType) ||
        accountLiquidity(account) === "illiquid")
    ) {
      throw new AssetTrackerDataError(
        `Future cash flow "${forecast.name}" references ineligible account "${accountId}"`,
      );
    }
  }
}

function validateFutureCashFlowReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  const planningCaseIds = indexPlanningCases(data);
  const records = indexFutureCashFlows(data, accounts, planningCaseIds);
  validateDecisionReferences(records);
  validateForecastAccounts(data.futureCashFlows, accounts);
}

function validateForecastAssumptions(
  set: ForecastAssumptionSet,
  accounts: ReadonlyMap<AccountId, Account>,
  assumptionIds: Set<string>,
): void {
  for (const assumption of set.assumptions) {
    if (assumptionIds.has(assumption.id)) {
      throw new AssetTrackerDataError(
        `Duplicate forecast assumption ID "${assumption.id}"`,
      );
    }
    assumptionIds.add(assumption.id);
    assertKnownAccount(
      accounts,
      assumption.accountId,
      `Forecast assumption "${assumption.name}"`,
    );
    if (
      assumption.accountId != null &&
      accounts.get(assumption.accountId)?.currency !== assumption.currency
    ) {
      throw new AssetTrackerDataError(
        `Forecast assumption "${assumption.name}" must use the currency of account "${assumption.accountId}"`,
      );
    }
  }
}

function validateForecastAssumptionSets(
  data: AssetTrackerData,
  accounts: ReadonlyMap<AccountId, Account>,
): void {
  const ids = new Set<string>();
  const activeSeries = new Set<string>();
  const assumptionIds = new Set<string>();
  for (const set of data.forecastAssumptionSets) {
    if (ids.has(set.id)) {
      throw new AssetTrackerDataError(
        `Duplicate forecast assumption set ID "${set.id}"`,
      );
    }
    ids.add(set.id);
    if (set.status === "active") {
      if (activeSeries.has(set.seriesId)) {
        throw new AssetTrackerDataError(
          `Forecast assumption series "${set.seriesId}" has more than one active version`,
        );
      }
      activeSeries.add(set.seriesId);
    }
    validateForecastAssumptions(set, accounts, assumptionIds);
    if (
      set.supersedesId != null &&
      !data.forecastAssumptionSets.some(({ id }) => id === set.supersedesId)
    ) {
      throw new AssetTrackerDataError(
        `Forecast assumption set "${set.name}" supersedes unknown version "${set.supersedesId}"`,
      );
    }
  }
}

function validateEmergencyFundPlans(
  data: AssetTrackerData,
  accounts: ReadonlyMap<AccountId, Account>,
): void {
  const ids = new Set<string>();
  const activeSeries = new Set<string>();
  const plans = data.emergencyFundPlans ?? [];
  for (const plan of plans) {
    if (ids.has(plan.id)) {
      throw new AssetTrackerDataError(
        `Duplicate emergency-fund plan ID "${plan.id}"`,
      );
    }
    ids.add(plan.id);
    if (plan.status === "active") {
      if (activeSeries.has(plan.seriesId)) {
        throw new AssetTrackerDataError(
          `Emergency-fund plan series "${plan.seriesId}" has more than one active version`,
        );
      }
      activeSeries.add(plan.seriesId);
    }
    for (const policy of plan.accountPolicies) {
      assertKnownAccount(
        accounts,
        policy.accountId,
        `Emergency-fund plan "${plan.name}"`,
      );
    }
    if (
      plan.supersedesId != null &&
      !plans.some(({ id }) => id === plan.supersedesId)
    ) {
      throw new AssetTrackerDataError(
        `Emergency-fund plan "${plan.name}" supersedes unknown version "${plan.supersedesId}"`,
      );
    }
  }
}

function validateSpendingBaselines(data: AssetTrackerData): void {
  const ids = new Set<string>();
  const activeSeries = new Set<string>();
  const baselines = data.spendingBaselines ?? [];
  for (const baseline of baselines) {
    if (ids.has(baseline.id)) {
      throw new AssetTrackerDataError(
        `Duplicate spending baseline ID "${baseline.id}"`,
      );
    }
    ids.add(baseline.id);
    if (baseline.status === "active") {
      if (activeSeries.has(baseline.seriesId)) {
        throw new AssetTrackerDataError(
          `Spending baseline series "${baseline.seriesId}" has more than one active version`,
        );
      }
      activeSeries.add(baseline.seriesId);
    }
    if (
      baseline.supersedesId != null &&
      !baselines.some(({ id }) => id === baseline.supersedesId)
    ) {
      throw new AssetTrackerDataError(
        `Spending baseline "${baseline.id}" supersedes unknown version "${baseline.supersedesId}"`,
      );
    }
  }
}

function indexInstruments(data: AssetTrackerData): Map<string, Instrument> {
  const instruments = new Map(
    (data.instruments ?? []).map((instrument) => [instrument.id, instrument]),
  );
  if (instruments.size !== (data.instruments ?? []).length) {
    throw new AssetTrackerDataError("Instrument IDs must be unique");
  }
  return instruments;
}

function assertUniqueObservationIds(data: AssetTrackerData): void {
  const observationIds = new Set<string>();
  const observations = [
    ...(data.holdingObservations ?? []),
    ...(data.priceObservations ?? []),
    ...(data.exchangeRateObservations ?? []),
  ];
  for (const observation of observations) {
    if (observationIds.has(observation.id)) {
      throw new AssetTrackerDataError(
        `Duplicate observation ID "${observation.id}"`,
      );
    }
    observationIds.add(observation.id);
  }
}

function validateInstrumentReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
  instruments: ReadonlyMap<string, Instrument>,
): void {
  for (const observation of data.holdingObservations ?? []) {
    assertKnownAccount(
      accounts,
      observation.accountId,
      `Holding observation "${observation.id}"`,
    );
    if (!instruments.has(observation.instrumentId)) {
      throw new AssetTrackerDataError(
        `Holding observation "${observation.id}" references unknown instrument "${observation.instrumentId}"`,
      );
    }
  }
  for (const observation of data.priceObservations ?? []) {
    if (!instruments.has(observation.instrumentId)) {
      throw new AssetTrackerDataError(
        `Price observation "${observation.id}" references unknown instrument "${observation.instrumentId}"`,
      );
    }
  }
}

function validateValuationReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  const instruments = indexInstruments(data);
  assertUniqueObservationIds(data);
  validateInstrumentReferences(data, accounts, instruments);
  assertValidCorrections(
    data.holdingObservations ?? [],
    "Holding",
    (record) => `${record.accountId}\0${record.instrumentId}`,
  );
  assertValidCorrections(
    data.priceObservations ?? [],
    "Price",
    (record) => record.instrumentId,
  );
  assertValidCorrections(
    data.exchangeRateObservations ?? [],
    "Exchange-rate",
    (record) =>
      `${record.fromCurrency}\0${record.toCurrency}\0${record.rateClass ?? "reference"}\0${record.source.id}`,
  );
}

function validatePropertyIndexHistoryReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  const propertyHistoryAccounts = new Set<string>();
  for (const history of data.propertyIndexHistories ?? []) {
    assertKnownAccount(
      accounts,
      history.accountId,
      `Property index history for account "${history.accountId}"`,
    );
    const account = accounts.get(history.accountId);
    if (account != null && account.assetType !== "property") {
      throw new AssetTrackerDataError(
        `Property index history references non-property account "${history.accountId}"`,
      );
    }
    if (propertyHistoryAccounts.has(history.accountId)) {
      throw new AssetTrackerDataError(
        `Duplicate property index history for account "${history.accountId}"`,
      );
    }
    propertyHistoryAccounts.add(history.accountId);
  }
}

function validatePropertyComparableSearchReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  const comparableSearchAccounts = new Set<string>();
  for (const search of data.propertyComparableSearches ?? []) {
    assertKnownAccount(
      accounts,
      search.accountId,
      `Property comparable search for account "${search.accountId}"`,
    );
    const account = accounts.get(search.accountId);
    if (account != null && account.assetType !== "property") {
      throw new AssetTrackerDataError(
        `Property comparable search references non-property account "${search.accountId}"`,
      );
    }
    if (comparableSearchAccounts.has(search.accountId)) {
      throw new AssetTrackerDataError(
        `Duplicate property comparable search for account "${search.accountId}"`,
      );
    }
    comparableSearchAccounts.add(search.accountId);
  }
}

function validateJobMoveScenarioReference(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
  recurringFlowIds: ReadonlySet<string>,
  futureCashFlowIds: ReadonlySet<string>,
  scenario: JobMoveScenario,
) {
  if (
    scenario.householdMemberId != null &&
    !data.household.members.some(({ id }) => id === scenario.householdMemberId)
  ) {
    throw new AssetTrackerDataError(
      `Job-move scenario "${scenario.name}" references unknown household member "${scenario.householdMemberId}"`,
    );
  }
  assertKnownAccount(
    accounts,
    scenario.destinationAccountId,
    `Job-move scenario "${scenario.name}"`,
  );
  assertKnownAccount(
    accounts,
    scenario.pensionAccountId,
    `Job-move scenario "${scenario.name}"`,
  );
  for (const flowId of scenario.replacedRecurringFlowIds) {
    if (!recurringFlowIds.has(flowId)) {
      throw new AssetTrackerDataError(
        `Job-move scenario "${scenario.name}" replaces unknown recurring flow "${flowId}"`,
      );
    }
  }
  for (const flowId of scenario.includedFutureCashFlowIds ?? []) {
    if (!futureCashFlowIds.has(flowId)) {
      throw new AssetTrackerDataError(
        `Job-move scenario "${scenario.name}" includes unknown future cash flow "${flowId}"`,
      );
    }
  }
}

function validateJobMoveScenarioReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  const recurringFlowIds = new Set(data.recurringFlows.map(({ id }) => id));
  const futureCashFlowIds = new Set(data.futureCashFlows.map(({ id }) => id));
  const scenarioIds = new Set<string>();
  for (const scenario of data.jobMoveScenarios ?? []) {
    if (scenarioIds.has(scenario.id)) {
      throw new AssetTrackerDataError(
        `Duplicate job-move scenario ID "${scenario.id}"`,
      );
    }
    scenarioIds.add(scenario.id);
    validateJobMoveScenarioReference(
      data,
      accounts,
      recurringFlowIds,
      futureCashFlowIds,
      scenario,
    );
  }
}

function validateTrackedDecision(
  decision: Extract<FinancialDecisionRecord, { kind: "tracked" }>,
): void {
  const checkpointIds = new Set(
    decision.forecast.checkpoints.map((checkpoint) => checkpoint.id),
  );
  if (checkpointIds.size !== decision.forecast.checkpoints.length) {
    throw new AssetTrackerDataError(
      `Decision "${decision.question}" has duplicate checkpoint IDs`,
    );
  }
  const observationIds = new Set<string>();
  const observedCheckpoints = new Set<string>();
  for (const observation of decision.observations) {
    if (!checkpointIds.has(observation.checkpointId)) {
      throw new AssetTrackerDataError(
        `Decision "${decision.question}" has an observation for unknown checkpoint "${observation.checkpointId}"`,
      );
    }
    if (
      observationIds.has(observation.id) ||
      observedCheckpoints.has(observation.checkpointId)
    ) {
      throw new AssetTrackerDataError(
        `Decision "${decision.question}" has duplicate observations`,
      );
    }
    observationIds.add(observation.id);
    observedCheckpoints.add(observation.checkpointId);
  }
}

function validateDecisionRecords(
  data: AssetTrackerData,
  accounts: ReadonlyMap<AccountId, Account>,
): void {
  const mortgageScenarios = data.mortgageScenarios ?? [];
  const decisionRecords = data.decisionRecords ?? [];
  const scenarios = new Map(
    mortgageScenarios.map((scenario) => [scenario.id, scenario]),
  );
  if (scenarios.size !== mortgageScenarios.length) {
    throw new AssetTrackerDataError("Mortgage scenario IDs must be unique");
  }
  const decisions = new Map(
    decisionRecords.map((decision) => [decision.id, decision]),
  );
  if (decisions.size !== decisionRecords.length) {
    throw new AssetTrackerDataError("Decision record IDs must be unique");
  }
  for (const scenario of mortgageScenarios) {
    assertKnownAccount(
      accounts,
      scenario.source.mortgageAccountId,
      `Mortgage scenario "${scenario.name}"`,
    );
    assertKnownAccount(
      accounts,
      scenario.source.propertyAccountId,
      `Mortgage scenario "${scenario.name}"`,
    );
    if (
      scenario.decisionRecordId != null &&
      !decisions.has(scenario.decisionRecordId)
    ) {
      throw new AssetTrackerDataError(
        `Mortgage scenario "${scenario.name}" references unknown decision "${scenario.decisionRecordId}"`,
      );
    }
  }
  for (const decision of decisionRecords) {
    if (decision.kind === "mortgage" && !scenarios.has(decision.scenarioId)) {
      throw new AssetTrackerDataError(
        `Decision "${decision.title}" references unknown mortgage scenario "${decision.scenarioId}"`,
      );
    }
    if (decision.kind === "tracked") {
      validateTrackedDecision(decision);
    }
  }
}

function validateReferences(
  data: AssetTrackerData,
  accounts: Map<AccountId, Account>,
): void {
  validateCoreReferences(data, accounts);
  validatePlannedExpenditureReferences(data, accounts);
  validateFutureCashFlowReferences(data, accounts);
  validateForecastAssumptionSets(data, accounts);
  validateSpendingBaselines(data);
  validateEmergencyFundPlans(data, accounts);
  validateValuationReferences(data, accounts);
  validatePropertyComparableSearchReferences(data, accounts);
  validatePropertyIndexHistoryReferences(data, accounts);
  validateJobMoveScenarioReferences(data, accounts);
  validateDecisionRecords(data, accounts);
  for (const planningCase of data.planningCases) {
    try {
      validateAssetTrackerPlanningCaseChecklist(
        planningCase,
        data.futureCashFlows,
        data.decisionRecords ?? [],
      );
    } catch (error) {
      throw new AssetTrackerDataError(
        error instanceof Error
          ? error.message
          : `Planning case "${planningCase.name}" has an invalid checklist`,
      );
    }
  }
}

function validateHmrcHouseholdMembers(data: AssetTrackerData): void {
  const householdMemberIds = new Set(
    data.household.members.map((member) => member.id),
  );
  for (const record of [
    ...(data.hmrcEmploymentObservations ?? []),
    ...(data.hmrcEmploymentLabels ?? []),
  ]) {
    if (!householdMemberIds.has(record.memberId)) {
      throw new AssetTrackerDataError(
        `HMRC employment fact references unknown household member "${record.memberId}"`,
      );
    }
  }
}

function validateBusinessWealthData(data: AssetTrackerData): void {
  try {
    validateBusinessWealth(data);
  } catch (error) {
    throw new AssetTrackerDataError(
      error instanceof Error ? error.message : "Invalid business wealth data",
    );
  }
}

function householdRetirementDraft(data: AssetTrackerData) {
  return data.household.activeScope.kind === "household" &&
    data.retirementDraft?.currency === data.settings.baseCurrency
    ? data.retirementDraft
    : undefined;
}

export function buildRepository(
  data: AssetTrackerData,
): AssetTrackerRepository {
  validateHouseholdOwnership(data);
  validateHmrcHouseholdMembers(data);
  validateHmrcObservationHistory(
    data.hmrcEmploymentObservations ?? [],
    data.hmrcEmploymentLabels ?? [],
  );
  const accounts = indexAccounts(data);
  validateReferences(data, accounts);
  const businessData = migrateLegacyBusinessWealth(
    migrateHouseholdOwnership(data),
  );
  validateBusinessWealthData(businessData);
  const snapshots = [...data.snapshots].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const capitalFlows = [...data.capitalFlows].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  return {
    accounts,
    snapshots,
    capitalFlows,
    incomeHistory: incomePeriods(data),
    household: data.household,
    retirementDraft: householdRetirementDraft(data),
    incomeContext: {
      receipts: data.incomeHistory.map((row) => {
        const owner = incomeOwner(data, row);
        return owner.kind === "personal"
          ? { ...row, memberId: owner.memberId }
          : row;
      }),
      ownership: businessData.ownership.accounts,
      names: new Map(
        data.household.members.map((member) => [member.id, member.displayName]),
      ),
    },
    salaryHistory: [...data.salaryHistory].sort((a, b) =>
      compareAcceptedAt(a.acceptedAt, b.acceptedAt),
    ),
    hmrcEmploymentObservations: [...(data.hmrcEmploymentObservations ?? [])],
    hmrcEmploymentLabels: [...(data.hmrcEmploymentLabels ?? [])],
    jobMoveScenarios: [...(data.jobMoveScenarios ?? [])].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
    transfers: data.transfers,
    recurringFlows: data.recurringFlows,
    plannedExpenditures: [...data.plannedExpenditures].sort((a, b) =>
      a.date.localeCompare(b.date),
    ),
    planningCases: [...data.planningCases].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
    futureCashFlows: [...data.futureCashFlows].sort((a, b) => {
      const aDate = futureCashFlowForecastItems([a])[0]?.date ?? "9999-12-31";
      const bDate = futureCashFlowForecastItems([b])[0]?.date ?? "9999-12-31";
      return aDate.localeCompare(bDate) || a.name.localeCompare(b.name);
    }),
    forecastAssumptionSets: [...data.forecastAssumptionSets].sort(
      (a, b) => a.name.localeCompare(b.name) || b.version - a.version,
    ),
    spendingBaselines: [...(data.spendingBaselines ?? [])].sort(
      (a, b) => b.version - a.version,
    ),
    emergencyFundPlans: [...(data.emergencyFundPlans ?? [])].sort(
      (a, b) => b.version - a.version,
    ),
    mortgageScenarios: data.mortgageScenarios ?? [],
    decisionRecords: data.decisionRecords ?? [],
    propertyComparableSearches: data.propertyComparableSearches ?? [],
    propertyIndexHistories: data.propertyIndexHistories ?? [],
    selectedPropertyValues: new Map(),
    instruments: new Map(
      (data.instruments ?? []).map((instrument) => [instrument.id, instrument]),
    ),
    holdingObservations: [...(data.holdingObservations ?? [])],
    priceObservations: [...(data.priceObservations ?? [])],
    exchangeRateObservations: [...(data.exchangeRateObservations ?? [])],
    financialEntities: [...businessData.financialEntities],
    accountOwnerships: [...businessData.accountOwnerships],
    shareOwnershipInterests: [...businessData.shareOwnershipInterests],
    entityObligations: [...businessData.entityObligations],
    entityTransfers: [...businessData.entityTransfers],
    companyEquityValuations: [...businessData.companyEquityValuations],
    settings: data.settings,
  };
}
