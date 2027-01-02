"use client";

import { createSelector } from "@reduxjs/toolkit";
import type { HouseholdTaxEstimate } from "finance-tax-rules/household-tax";
import type {
  FundScenario,
  HouseholdScenario,
  SavingScenario,
} from "personal-finance-contracts/planner-drafts";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Provider as ReduxProvider, shallowEqual } from "react-redux";
import { pricePaidArchive } from "@/personal-finance-app/content/propertyComparables";
import { housePriceIndexArchive } from "@/personal-finance-app/content/propertyIndexHistory";
import {
  type AcceptHmrcImportInput,
  type AccountDetailView,
  type AccountId,
  type AccountSummaryView,
  type AddCashFlowDecisionInput,
  type AddCommitmentInput,
  type AddDecisionInterpretationInput,
  type AddForecastAssumptionInput,
  type AddPlannedExpenditureInput,
  type AddPlanningChecklistItemInput,
  type AddRecurringFlowInput,
  type AdoptedDecisionForecastRecord,
  type AdoptedForecastReconciliation,
  type AssetAllocationDataPoint,
  type AssetTrackerBackup,
  type AssetTrackerBackupPreview,
  type AssetTrackerData,
  type AssetType,
  analyseEmergencyFund,
  applyEmergencyFundDerivedFacts,
  balanceReviewKey,
  baselineCashFlows,
  buildAccountReadModels,
  buildAdoptDecisionForecastInput,
  buildPropertyComparableViews,
  buildPropertyValueHistoryViews,
  buildRepository,
  type ClearAccountHistoryInput,
  type CreateAccountInput,
  type CreateDecisionRecordInput,
  type CreateForecastAssumptionSetInput,
  type CreatePlanningCaseInput,
  type Currency,
  compareDecisionScenarios,
  compareJobMoveScenario,
  createAssetTrackerBackup,
  currentSalaryHistory,
  type DecisionScenarioComparison,
  type DecisionScenarioComparisonInput,
  type DeleteCapitalFlowInput,
  type DeleteSalaryRecordInput,
  type DeleteSnapshotInput,
  deriveEmergencyFundFacts,
  type EmergencyFundAnalysis,
  type EmergencyFundDerivedFacts,
  type EmergencyFundPlan,
  type EmergencyFundPlanInput,
  type FinancialDecisionRecord,
  type ForecastAssumptionSet,
  type FutureCashFlow,
  getAssetAllocationTimeSeries,
  getDiversification,
  getHouseholdTaxOverview,
  getHousingPlanningPosition,
  getInvestmentPerformance,
  getLatestPortfolioValuation,
  getNetWorthTimeSeries,
  getPortfolioAnnualReturn,
  getPortfolioContributionTimeSeries,
  getPortfolioFinancialIndependence,
  getPortfolioPositionSummary,
  getTotalByAssetType,
  type HmrcEmploymentLabel,
  type HmrcEmploymentObservation,
  type Household,
  type HouseholdScope,
  type HouseholdSoleTraderScenario,
  type HousingPlanningPosition,
  type ImportAccountHistoryInput,
  type ImportIncomeHistoryInput,
  type ImportSalaryHistoryInput,
  type IncomeRecord,
  isOriginalIncome,
  type JobMoveScenario,
  type JobMoveScenarioComparison,
  type Money,
  type MortgageScenario,
  memberCashAccounts,
  type NetWorthDataPoint,
  type Ownership,
  type PlannedExpenditure,
  type PlanningCase,
  type PortfolioContributionDataPoint,
  type PortfolioFinancialIndependence,
  type PortfolioPositionSummary,
  type PropertyComparableView,
  type PropertyValueHistoryView,
  personalOwnership,
  previewAssetTrackerBackup,
  type RecordActualCashFlowInput,
  type RecordBalanceInput,
  type RecordDecisionObservationInput,
  type RecordTransferInput,
  type RecurringFlow,
  type ReplacementIncomeThreshold,
  type ReplacementIncomeThresholdRequest,
  type RevisitAdoptedDecisionInput,
  reconcileAdoptedDecisionForecast,
  type SalaryHistoryRecord,
  type SaveConsultancyComparisonInput,
  type SaveEmergencyFundPlanInput,
  type SaveJobMoveScenarioInput,
  type SaveMortgageScenarioInput,
  type SaveSalaryRecordInput,
  type SaveSpendingBaselineInput,
  type SaveTaxSetupInput,
  type SetAccountLiquidityInput,
  type SetAccountWrapperInput,
  type SetBirthMonthInput,
  type SetExpectedReturnInput,
  type SetMortgageTermsInput,
  type SetPlanningChecklistItemStatusInput,
  type SetPropertyValueSelectionInput,
  type SetStatePensionInput,
  type SpendingBaseline,
  SUPPORTED_CURRENCIES,
  scopeAssetTrackerData,
  solveReplacementIncomeThresholds,
  suggestedAnnualEmploymentIncomePence,
  type TaxPositionData,
  type Transfer,
  type UpdateCashFlowDecisionInput,
  type ValuationIssue,
  withSelectedPropertyValues,
} from "@/personal-finance-app/domain";
import {
  buildBaseCurrencyFlowSankeyData,
  type FlowSankeyData,
  toBalancesCsv,
  todayIsoDate,
} from "@/personal-finance-app/lib";
import { createAssetTrackerCommandAdapter } from "@/personal-finance-app/state/asset-tracker-command-adapter";
import {
  createAssetTrackerStore,
  selectAssetTrackerData,
  selectHasLocalChanges,
  selectLocalDataError,
  selectLocalDataStatus,
  useAssetTrackerSelector,
} from "@/personal-finance-app/state/asset-tracker-store";
import { createDurableAssetTrackerApi } from "../api/durable-assettracker";
import {
  balanceImportSource,
  type ReviewedBalances,
} from "../domain/balanceImport";
import { buildCashSchedule } from "../domain/cashCalendar";
import { type ForecastReview, forecastReview } from "../domain/dataQuality";
import { forecastPayroll, withForecastPayroll } from "../domain/datedPayroll";
import { employmentPayReferences } from "../domain/employmentPayReferences";
import type { FundScenarioEdit } from "../domain/fundScenario";
import type { PerformanceFrequency } from "../domain/historicalPerformance";
import type { CashAccountEdit } from "../domain/householdCash";
import {
  householdForecast,
  mortgageFunding,
} from "../domain/householdForecast";
import type { RelationshipEdit } from "../domain/householdRelationship";
import type { HouseholdScenarioEdit } from "../domain/householdScenarioEdit";
import { pensionEvidence } from "../domain/pensionEvidence";
import type { PositionEdit } from "../domain/positionEdits";
import { visiblePositions, withPositions } from "../domain/positions";
import type { PropertyEdit } from "../domain/recordedProperties";
import type {
  RetirementPlan,
  RetirementPlanEdit,
} from "../domain/retirementPlan";
import type { SavingEdit } from "../domain/savingScenario";
import type { WorkspaceMode } from "./demo-session";

export interface AssetTrackerContextValue {
  accounts: AccountSummaryView[];
  forecastReview: () => ForecastReview;
  accountDetails: AccountDetailView[];
  pensionEvidence: () => ReturnType<typeof pensionEvidence>;
  investmentPerformance: (
    frequency?: PerformanceFrequency,
  ) => ReturnType<typeof getInvestmentPerformance>;
  getBalanceImportSource(): ReturnType<typeof balanceImportSource>;
  mergeAccountBalances(input: ReviewedBalances): Promise<void>;
  balanceReviewKey(id: string): string | undefined;
  netWorthData: NetWorthDataPoint[];
  netWorthDataByCurrency: Record<Currency, NetWorthDataPoint[]>;
  contributionData: PortfolioContributionDataPoint[];
  assetAllocation: { assetType: AssetType; total: number }[];
  assetAllocationHistory: AssetAllocationDataPoint[];
  diversification: ReturnType<typeof getDiversification>;
  transfers: Transfer[];
  forecastFlows: RecurringFlow[];
  estimatedPayIds: string[];
  cashAccountsByMember: Record<
    string,
    { id: string; name: string; provider: string }[]
  >;
  recurringFlows: RecurringFlow[];
  recurringFlowOwnership: Record<string, Ownership>;
  plannedExpenditures: PlannedExpenditure[];
  planningCases: PlanningCase[];
  futureCashFlows: FutureCashFlow[];
  baselineCashFlows: FutureCashFlow[];
  forecastAssumptionSets: ForecastAssumptionSet[];
  spendingBaselines: SpendingBaseline[];
  emergencyFundPlans: EmergencyFundPlan[];
  emergencyFundFacts: EmergencyFundDerivedFacts;
  emergencyFundAnalysis: EmergencyFundAnalysis | null;
  cashSchedule(
    today: string,
    months: number,
  ): ReturnType<typeof buildCashSchedule>;
  compareDecisionScenario(
    input: Pick<
      DecisionScenarioComparisonInput,
      "decisionIds" | "horizonMonths" | "reserveMonths"
    >,
  ): DecisionScenarioComparison;
  analyseEmergencyFundDraft(
    input: EmergencyFundPlanInput,
  ): EmergencyFundAnalysis;
  mortgageScenarios: MortgageScenario[];
  decisionRecords: FinancialDecisionRecord[];
  reconcileAdoptedForecast(
    forecast: AdoptedDecisionForecastRecord,
  ): AdoptedForecastReconciliation;
  incomeHistory: IncomeRecord[];
  hasOriginalIncome: boolean;
  salaryHistory: SalaryHistoryRecord[];
  hmrcEmploymentObservations: HmrcEmploymentObservation[];
  hmrcEmploymentLabels: HmrcEmploymentLabel[];
  currentSalaryHistory: SalaryHistoryRecord[];
  employmentPayReferences: ReturnType<typeof employmentPayReferences>;
  jobMoveScenarios: JobMoveScenario[];
  householdScenarios: HouseholdScenario[];
  saveHouseholdScenario(edit: HouseholdScenarioEdit): Promise<void>;
  savingScenarios: SavingScenario[];
  saveSavingScenario(edit: SavingEdit): Promise<void>;
  fundScenarios: FundScenario[];
  saveFundScenarios(edit: FundScenarioEdit): Promise<void>;
  retirementDraft?: RetirementPlan;
  saveRetirementDraft(edit: RetirementPlanEdit): Promise<void>;
  compareJobMoveScenario(
    scenario: string | JobMoveScenario,
    horizonMonths: number,
    fiOptions?: { retirementDate?: string; shortfallBorrowingRate?: number },
  ): JobMoveScenarioComparison;
  solveReplacementIncomeThresholds(
    input: ReplacementIncomeThresholdRequest,
  ): ReplacementIncomeThreshold[];
  flowSankeyData: FlowSankeyData;
  financialIndependence: PortfolioFinancialIndependence;
  housingPlanningPosition: HousingPlanningPosition | null;
  taxMemberIds: string[];
  taxEstimate: HouseholdTaxEstimate;
  taxPosition?: TaxPositionData;
  soleTraderScenarios: HouseholdSoleTraderScenario[];
  taxSetupIncomeSuggestions: Record<
    string,
    ReturnType<typeof suggestedAnnualEmploymentIncomePence>
  >;
  /** Annualised portfolio growth, excluding recorded external money in/out */
  portfolioReturn: number | null;
  positionSummary: PortfolioPositionSummary | null;
  /** Expected annual inflation used to express values in today's money */
  inflation: number;
  /** The net worth the user is aiming for, if set */
  netWorthTarget: Money | null;
  /** Whether the target is expressed in today's money (inflation-adjusted) */
  netWorthTargetIsReal: boolean;
  /** Sustainable annual withdrawal used to derive the FI target */
  withdrawalRate: number;
  /** Currency used for every household-level value. */
  baseCurrency: Currency;
  valuationDate: string | null;
  valuationIssues: ValuationIssue[];
  propertyComparableViews: PropertyComparableView[];
  propertyValueHistories: PropertyValueHistoryView[];
  household: Household;
  positions: ReturnType<typeof visiblePositions>;
  localDatasetId: string | undefined;
  householdOpenPropertyCount: number;
  householdAccounts: Array<{
    id: string;
    name: string;
    provider: string;
    linkedAccountId?: string;
    ownership: Ownership;
  }>;
  /** True for a saved household or an edited demo */
  hasLocalChanges: boolean;
  localDataStatus: "loading" | "ready" | "error";
  localDataError: string | null;
  retryLocalData(): void;
  createAccount(input: CreateAccountInput): Promise<void>;
  recordBalance(input: RecordBalanceInput): Promise<void>;
  recordTransfer(input: RecordTransferInput): Promise<void>;
  closeAccount(
    accountId: AccountId,
    transferToAccountId?: AccountId,
  ): Promise<void>;
  clearAccountHistory(input: ClearAccountHistoryInput): Promise<void>;
  deleteSnapshot(input: DeleteSnapshotInput): Promise<void>;
  deleteCapitalFlow(input: DeleteCapitalFlowInput): Promise<void>;
  importAccountHistory(input: ImportAccountHistoryInput): Promise<void>;
  importIncomeHistory(input: ImportIncomeHistoryInput): Promise<void>;
  importSalaryHistory(input: ImportSalaryHistoryInput): Promise<void>;
  acceptHmrcImport(input: AcceptHmrcImportInput): Promise<void>;
  saveSalaryRecord(input: SaveSalaryRecordInput): Promise<void>;
  deleteSalaryRecord(input: DeleteSalaryRecordInput): Promise<void>;
  saveTaxSetup(input: SaveTaxSetupInput): Promise<void>;
  clearIncomeHistory(): Promise<void>;
  addRecurringFlow(input: AddRecurringFlowInput): Promise<void>;
  createPlanningCase(input: CreatePlanningCaseInput): Promise<void>;
  addPlanningChecklistItem(input: AddPlanningChecklistItemInput): Promise<void>;
  setPlanningChecklistItemStatus(
    input: SetPlanningChecklistItemStatusInput,
  ): Promise<void>;
  addCommitment(input: AddCommitmentInput): Promise<void>;
  addCashFlowDecision(input: AddCashFlowDecisionInput): Promise<void>;
  updateCashFlowDecision(input: UpdateCashFlowDecisionInput): Promise<void>;
  setCashFlowDecisionStatus(
    id: string,
    status: "considering" | "selected" | "declined",
  ): Promise<void>;
  setCommitmentStatus(
    id: string,
    status: "active" | "cancelled",
  ): Promise<void>;
  recordActualCashFlow(input: RecordActualCashFlowInput): Promise<void>;
  deleteFutureCashFlow(id: string): Promise<void>;
  createForecastAssumptionSet(
    input: CreateForecastAssumptionSetInput,
  ): Promise<void>;
  addForecastAssumption(input: AddForecastAssumptionInput): Promise<void>;
  versionForecastAssumptionSet(id: string): Promise<void>;
  deleteForecastAssumption(setId: string, assumptionId: string): Promise<void>;
  addPlannedExpenditure(input: AddPlannedExpenditureInput): Promise<void>;
  deleteRecurringFlow(id: string): Promise<void>;
  deletePlannedExpenditure(id: string): Promise<void>;
  materializeFlow(flowId: string): Promise<void>;
  setExpectedReturn(input: SetExpectedReturnInput): Promise<void>;
  setAccountWrapper(input: SetAccountWrapperInput): Promise<void>;
  setAccountLiquidity(input: SetAccountLiquidityInput): Promise<void>;
  setPropertyProfile(edit: PropertyEdit): Promise<void>;
  setMortgageTerms(input: SetMortgageTermsInput): Promise<void>;
  setPropertyValueSelection(
    input: SetPropertyValueSelectionInput,
  ): Promise<void>;
  setInflation(rate: number): Promise<void>;
  setBaseCurrency(currency: Currency): Promise<void>;
  setWithdrawalRate(rate: number): Promise<void>;
  saveMortgageScenario(input: SaveMortgageScenarioInput): Promise<void>;
  createDecisionRecord(input: CreateDecisionRecordInput): Promise<void>;
  adoptDecisionForecast(input: {
    decisionIds: readonly string[];
    horizonMonths: number;
    reserveMonths: number | null;
    title?: string;
  }): Promise<void>;
  revisitAdoptedDecision(input: RevisitAdoptedDecisionInput): Promise<void>;
  recordDecisionObservation(
    input: RecordDecisionObservationInput,
  ): Promise<void>;
  addDecisionInterpretation(
    input: AddDecisionInterpretationInput,
  ): Promise<void>;
  savePosition(input: PositionEdit): Promise<void>;
  saveEmergencyFundPlan(input: SaveEmergencyFundPlanInput): Promise<void>;
  saveSpendingBaseline(input: SaveSpendingBaselineInput): Promise<void>;
  saveConsultancyComparison(
    input: SaveConsultancyComparisonInput,
  ): Promise<void>;
  saveJobMoveScenario(input: SaveJobMoveScenarioInput): Promise<void>;
  duplicateJobMoveScenario(id: string): Promise<void>;
  deleteJobMoveScenario(id: string): Promise<void>;
  setNetWorthTarget(
    target: number | null,
    inTodaysMoney?: boolean,
  ): Promise<void>;
  addHouseholdMember(displayName: string): Promise<void>;
  renameHouseholdMember(memberId: string, displayName: string): Promise<void>;
  setDefaultCashAccount(input: CashAccountEdit): Promise<void>;
  setHouseholdRelationship(input: RelationshipEdit): Promise<void>;
  setStatePension(input: SetStatePensionInput): Promise<void>;
  setBirthMonth(input: SetBirthMonthInput): Promise<void>;
  setActiveHouseholdScope(scope: HouseholdScope): Promise<void>;
  setAccountOwnership(accountId: string, ownership: Ownership): Promise<void>;
  clearData(): Promise<void>;
  resetData(): Promise<void>;
  downloadBackup(): Promise<void>;
  exportCsv(): void;
  exportTaxEstimate(): void;
  previewBackup(file: File): Promise<AssetTrackerBackupPreview>;
  restoreBackup(backup: AssetTrackerBackup): Promise<void>;
}

export function downloadFile(
  filename: string,
  content: string,
  mime: string,
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function taxFlowContext(
  data: AssetTrackerData,
  estimate: HouseholdTaxEstimate,
) {
  return data.taxPosition == null
    ? undefined
    : { estimate, records: data.taxPosition };
}

function downloadTaxEstimate(estimate: HouseholdTaxEstimate): void {
  downloadFile(
    `assettracker-tax-estimate-${estimate.taxYear}.json`,
    JSON.stringify(estimate, null, 2),
    "application/json",
  );
}

function propertyEvidenceViews(
  repository: ReturnType<typeof buildRepository>,
): Pick<
  AssetTrackerContextValue,
  "propertyComparableViews" | "propertyValueHistories"
> {
  return {
    propertyComparableViews: buildPropertyComparableViews(
      repository.propertyComparableSearches,
      pricePaidArchive,
      housePriceIndexArchive,
    ),
    propertyValueHistories: buildPropertyValueHistoryViews(
      repository.propertyIndexHistories,
      housePriceIndexArchive,
    ),
  };
}

function resolveEmergencyFundViews(
  repository: ReturnType<typeof buildRepository>,
  annualCurrentExpenditure: number | null,
  valuationDate: string,
) {
  const facts = deriveEmergencyFundFacts(
    repository,
    annualCurrentExpenditure,
    valuationDate,
  );
  const plans = repository.emergencyFundPlans.map((plan) =>
    applyEmergencyFundDerivedFacts(plan, facts),
  );
  return {
    activePlan: plans.find(({ status }) => status === "active"),
    facts,
    plans,
  };
}

function decisionComparison(
  repository: ReturnType<typeof buildRepository>,
  financialIndependence: PortfolioFinancialIndependence,
  emergencyFundAnalysis: EmergencyFundAnalysis | null,
  valuationDate: string,
) {
  return (
    input: Pick<
      DecisionScenarioComparisonInput,
      "decisionIds" | "horizonMonths" | "reserveMonths"
    >,
  ) =>
    compareDecisionScenarios(repository, {
      ...input,
      startDate: valuationDate,
      annualExpenditure: financialIndependence.representativeAnnualExpenditure,
      annualCurrentExpenditure:
        financialIndependence.representativeAnnualCurrentExpenditure,
      financialIndependenceTarget: financialIndependence.target,
      emergencyFundAnalysis,
    });
}

function householdDecisionComparison(
  repository: ReturnType<typeof buildRepository>,
  today: string,
) {
  const valuationDate = getLatestPortfolioValuation(repository)?.date ?? today;
  const financialIndependence = getPortfolioFinancialIndependence(
    repository,
    valuationDate,
    today,
  );
  const emergencyFund = resolveEmergencyFundViews(
    repository,
    financialIndependence.representativeAnnualCurrentExpenditure,
    valuationDate,
  );
  const emergencyFundAnalysis =
    emergencyFund.activePlan == null
      ? null
      : analyseEmergencyFund(
          repository,
          emergencyFund.activePlan,
          valuationDate,
        );
  return decisionComparison(
    repository,
    financialIndependence,
    emergencyFundAnalysis,
    valuationDate,
  );
}

export function buildHouseholdAdoptedDecisionForecast(
  data: AssetTrackerData,
  input: {
    decisionIds: readonly string[];
    horizonMonths: number;
    reserveMonths: number | null;
    title?: string;
  },
) {
  const baseRepository = buildRepository(data);
  const propertyEvidence = propertyEvidenceViews(baseRepository);
  const repository = withSelectedPropertyValues(
    baseRepository,
    propertyEvidence.propertyValueHistories,
  );
  const today = todayIsoDate();
  const planning = mortgageFunding(householdForecast(data, today));
  const forecast = {
    ...repository,
    recurringFlows: withForecastPayroll(
      planning.recurringFlows,
      forecastPayroll(data, today),
    ),
  };
  const comparison = householdDecisionComparison(forecast, today)(input);
  return buildAdoptDecisionForecastInput(forecast, comparison, {
    reviewFrom: today,
    title:
      input.title ??
      `${comparison.judgments.map(({ name }) => name).join(" + ")} live forecast`,
    calculationVersion: "decision-scenario-v2",
    reserveMonths: input.reserveMonths,
  });
}

function jobMoveComparison(
  repository: ReturnType<typeof buildRepository>,
  financialIndependence: PortfolioFinancialIndependence,
  emergencyFundAnalysis: EmergencyFundAnalysis | null,
  valuationDate: string,
) {
  return (
    scenarioInput: string | JobMoveScenario,
    horizonMonths: number,
    fiOptions?: { retirementDate?: string; shortfallBorrowingRate?: number },
  ) => {
    const scenario =
      typeof scenarioInput === "string"
        ? repository.jobMoveScenarios.find(
            (candidate) => candidate.id === scenarioInput,
          )
        : scenarioInput;
    if (scenario == null) throw new Error("Job-move scenario not found");
    return compareJobMoveScenario({
      repository,
      scenario,
      horizonMonths,
      startDate: valuationDate,
      annualExpenditure: financialIndependence.representativeAnnualExpenditure,
      annualCurrentExpenditure:
        financialIndependence.representativeAnnualCurrentExpenditure,
      financialIndependenceTarget: financialIndependence.target,
      shortfallBorrowingRate: fiOptions?.shortfallBorrowingRate,
      fiPlanning: fiOptions && {
        retirementDate: fiOptions.retirementDate,
        expectedRealReturn: financialIndependence.expectedRealReturn,
        mortgageCashFlow: financialIndependence.mortgageCashFlow,
        mortgagePaymentsInTodaysMoney:
          financialIndependence.mortgagePaymentsInTodaysMoney,
        mortgageReserve: financialIndependence.mortgageReserve,
      },
      compensationDate: financialIndependence.compensationDate,
      baselineCompensation: financialIndependence.currentCompensation,
      emergencyFundAnalysis,
    });
  };
}

function replacementIncomeThresholdSolver(
  repository: ReturnType<typeof buildRepository>,
  financialIndependence: PortfolioFinancialIndependence,
  emergencyFundAnalysis: EmergencyFundAnalysis | null,
  valuationDate: string,
) {
  return (request: ReplacementIncomeThresholdRequest) => {
    const scenario = repository.jobMoveScenarios.find(
      (candidate) => candidate.id === request.scenarioId,
    );
    if (scenario == null) throw new Error("Job-move scenario not found");
    return solveReplacementIncomeThresholds({
      repository,
      scenario,
      startDate: valuationDate,
      roleStartDates: request.roleStartDates,
      assumptionSets: request.assumptionSets,
      goal: request.goal,
      horizonMonths: request.horizonMonths,
      annualCurrentExpenditure:
        financialIndependence.representativeAnnualCurrentExpenditure,
      financialIndependenceTarget: financialIndependence.target,
      compensationDate: financialIndependence.compensationDate,
      baselineCompensation: financialIndependence.currentCompensation,
      emergencyFundAnalysis,
      maximumAnnualIncome: request.maximumAnnualIncome,
    });
  };
}

function buildAssetTrackerViews(data: AssetTrackerData) {
  const baseRepository = buildRepository(scopeAssetTrackerData(data));
  const propertyEvidence = propertyEvidenceViews(baseRepository);
  const repository = withSelectedPropertyValues(
    baseRepository,
    propertyEvidence.propertyValueHistories,
  );
  const today = todayIsoDate();
  const planning = mortgageFunding(householdForecast(data, today));
  const changes = forecastPayroll(data, today);
  const forecast = {
    ...repository,
    recurringFlows: withForecastPayroll(
      scopeAssetTrackerData(planning).recurringFlows,
      changes,
    ),
  };
  const { taxEstimate, taxMemberIds } = getHouseholdTaxOverview(
    planning,
    today,
  );
  const { summaries: accounts, details: accountDetails } =
    buildAccountReadModels(repository);
  const netWorthRepository = withPositions(repository, data);
  const netWorthDataByCurrency = Object.fromEntries(
    SUPPORTED_CURRENCIES.map((currency) => [
      currency,
      getNetWorthTimeSeries({
        ...netWorthRepository,
        settings: { ...repository.settings, baseCurrency: currency },
      }),
    ]),
  ) as Record<Currency, NetWorthDataPoint[]>;
  const netWorthData = netWorthDataByCurrency[repository.settings.baseCurrency];
  const latestValuation = getLatestPortfolioValuation(netWorthRepository);
  const valuationDate = latestValuation?.date ?? today;
  const financialIndependence = getPortfolioFinancialIndependence(
    forecast,
    valuationDate,
    today,
  );
  const emergencyFund = resolveEmergencyFundViews(
    repository,
    financialIndependence.representativeAnnualCurrentExpenditure,
    valuationDate,
  );
  const emergencyFundAnalysis =
    emergencyFund.activePlan == null
      ? null
      : analyseEmergencyFund(
          repository,
          emergencyFund.activePlan,
          valuationDate,
        );
  const compareDecisions = decisionComparison(
    forecast,
    financialIndependence,
    emergencyFundAnalysis,
    valuationDate,
  );
  return {
    accounts,
    forecastReview: () =>
      forecastReview({
        repository: forecast,
        household: data.household,
        ownership: data.ownership,
        today,
        valuation: latestValuation,
        fi: financialIndependence,
      }),
    accountDetails,
    pensionEvidence: () => pensionEvidence(data, todayIsoDate()),
    investmentPerformance: (frequency?: PerformanceFrequency) =>
      getInvestmentPerformance(repository, frequency),
    getBalanceImportSource: () => balanceImportSource(data),
    balanceReviewKey: (id: string) => balanceReviewKey(data, id),
    netWorthData,
    netWorthDataByCurrency,
    contributionData: getPortfolioContributionTimeSeries(repository),
    assetAllocation: getTotalByAssetType(netWorthRepository),
    assetAllocationHistory: getAssetAllocationTimeSeries(netWorthRepository),
    diversification: getDiversification(netWorthRepository, latestValuation),
    transfers: repository.transfers,
    forecastFlows: forecast.recurringFlows,
    estimatedPayIds: [
      ...new Set(
        planning.recurringFlows.flatMap((f: RecurringFlow) =>
          f.projection?.kind === "payroll" &&
          f.compensationKind === "takeHomeIncome"
            ? [f.projection.memberId]
            : [],
        ),
      ),
    ],
    cashAccountsByMember: Object.fromEntries(
      data.household.members.map((m) => [
        m.id,
        memberCashAccounts(data, m.id).map(({ id, name, provider }) => ({
          id,
          name,
          provider,
        })),
      ]),
    ),
    recurringFlows: repository.recurringFlows,
    recurringFlowOwnership: Object.fromEntries(
      repository.recurringFlows.map(({ id }) => [
        id,
        data.ownership.recurringFlows[id] ??
          personalOwnership(data.household.members[0]?.id ?? "primary"),
      ]),
    ),
    plannedExpenditures: repository.plannedExpenditures,
    planningCases: repository.planningCases,
    futureCashFlows: repository.futureCashFlows,
    // A member can share a cost linked to another member's hidden job trial.
    baselineCashFlows: baselineCashFlows(
      repository.futureCashFlows,
      data.jobMoveScenarios ?? [],
    ),
    forecastAssumptionSets: repository.forecastAssumptionSets,
    spendingBaselines: repository.spendingBaselines,
    emergencyFundPlans: emergencyFund.plans,
    emergencyFundFacts: emergencyFund.facts,
    emergencyFundAnalysis,
    cashSchedule: (today: string, months: number) =>
      buildCashSchedule(
        forecast,
        financialIndependence,
        valuationDate,
        today,
        months,
      ),
    compareDecisionScenario: compareDecisions,
    buildAdoptedDecisionForecast: (input: {
      decisionIds: readonly string[];
      horizonMonths: number;
      reserveMonths: number | null;
      title?: string;
    }) => {
      return buildHouseholdAdoptedDecisionForecast(data, input);
    },
    analyseEmergencyFundDraft: (input: EmergencyFundPlanInput) =>
      analyseEmergencyFund(
        repository,
        applyEmergencyFundDerivedFacts(input, emergencyFund.facts),
        valuationDate,
      ),
    mortgageScenarios: repository.mortgageScenarios,
    decisionRecords: repository.decisionRecords,
    reconcileAdoptedForecast: (forecast: AdoptedDecisionForecastRecord) =>
      reconcileAdoptedDecisionForecast(forecast, repository),
    incomeHistory: repository.incomeHistory,
    hasOriginalIncome: data.incomeHistory.some((row) =>
      isOriginalIncome(data, row),
    ),
    salaryHistory: repository.salaryHistory,
    hmrcEmploymentObservations: repository.hmrcEmploymentObservations,
    hmrcEmploymentLabels: repository.hmrcEmploymentLabels,
    currentSalaryHistory: currentSalaryHistory(repository.salaryHistory),
    employmentPayReferences: employmentPayReferences(
      data,
      repository,
      today,
      changes,
    ),
    jobMoveScenarios: repository.jobMoveScenarios,
    householdScenarios: (data.householdScenarios ?? []).filter(
      (s) =>
        s.scopeMemberId ===
        (data.household.activeScope.kind === "member"
          ? data.household.activeScope.memberId
          : undefined),
    ),
    savingScenarios: (data.savingScenarios ?? []).filter(
      (s) =>
        data.household.activeScope.kind === "household" ||
        data.household.activeScope.memberId === s.memberId,
    ),
    fundScenarios: (data.fundScenarios ?? []).filter(
      (scenario) =>
        data.household.activeScope.kind === "household" ||
        data.household.activeScope.memberId === scenario.memberId,
    ),
    retirementDraft:
      data.household.activeScope.kind === "household"
        ? data.retirementDraft
        : undefined,
    compareJobMoveScenario: jobMoveComparison(
      forecast,
      financialIndependence,
      emergencyFundAnalysis,
      valuationDate,
    ),
    solveReplacementIncomeThresholds: replacementIncomeThresholdSolver(
      forecast,
      financialIndependence,
      emergencyFundAnalysis,
      valuationDate,
    ),
    flowSankeyData: buildBaseCurrencyFlowSankeyData(
      forecast,
      accountDetails,
      today,
      taxFlowContext(planning, taxEstimate),
    ),
    financialIndependence,
    housingPlanningPosition: getHousingPlanningPosition(
      forecast,
      financialIndependence,
      valuationDate,
    ),
    taxMemberIds,
    taxEstimate,
    taxPosition: data.taxPosition,
    soleTraderScenarios: data.soleTraderScenarios ?? [],
    taxSetupIncomeSuggestions: Object.fromEntries(
      data.household.members.map(({ id }) => [
        id,
        suggestedAnnualEmploymentIncomePence(planning, id, taxEstimate.taxYear),
      ]),
    ),
    portfolioReturn: getPortfolioAnnualReturn(repository),
    positionSummary: getPortfolioPositionSummary(netWorthRepository),
    inflation: repository.settings.expectedAnnualInflation,
    netWorthTarget: repository.settings.targetNetWorth ?? null,
    netWorthTargetIsReal: repository.settings.targetNetWorthIsReal ?? false,
    withdrawalRate: repository.settings.withdrawalRate,
    baseCurrency: repository.settings.baseCurrency,
    valuationDate: latestValuation?.date ?? null,
    valuationIssues: latestValuation?.issues ?? [],
    ...propertyEvidence,
    household: data.household,
    positions: visiblePositions(data),
    localDatasetId: data.localDatasetId,
    householdOpenPropertyCount: data.accounts.filter(
      (account) => account.assetType === "property" && !account.closedAt,
    ).length,
    householdAccounts: data.accounts.map((account) => ({
      id: account.id,
      name: account.name,
      provider: account.provider,
      linkedAccountId: account.linkedAccountId,
      ownership:
        data.ownership.accounts[account.id] ??
        personalOwnership(data.household.members[0]?.id ?? "primary"),
    })),
  };
}

export const selectAssetTrackerViews = createSelector(
  [selectAssetTrackerData],
  buildAssetTrackerViews,
);

type AssetTrackerViews = ReturnType<typeof buildAssetTrackerViews>;
type AssetTrackerActions = Omit<
  AssetTrackerContextValue,
  | keyof AssetTrackerViews
  | "hasLocalChanges"
  | "localDataStatus"
  | "localDataError"
>;

const AssetTrackerContext = createContext<AssetTrackerActions | null>(null);

type AssetTrackerProviderProps = Readonly<{
  children: ReactNode;
  mode?: WorkspaceMode;
}>;

function planActions(
  mutate: ReturnType<typeof createAssetTrackerCommandAdapter>["run"],
): Pick<
  AssetTrackerActions,
  | "saveHouseholdScenario"
  | "saveSavingScenario"
  | "saveFundScenarios"
  | "saveRetirementDraft"
> {
  return {
    saveHouseholdScenario: (edit) =>
      mutate("household timelines updated", (api) =>
        api.saveHouseholdScenario(edit),
      ),
    saveSavingScenario: (edit) =>
      mutate("saving scenarios updated", (api) => api.saveSavingScenario(edit)),
    saveFundScenarios: (edit) =>
      mutate("taxable fund comparisons updated", (api) =>
        api.saveFundScenarios(edit),
      ),
    saveRetirementDraft: (edit) =>
      mutate("retirement plan saved", (api) => api.saveRetirementDraft(edit)),
  };
}

function profileActions(
  mutate: ReturnType<typeof createAssetTrackerCommandAdapter>["run"],
): Pick<
  AssetTrackerActions,
  | "addHouseholdMember"
  | "renameHouseholdMember"
  | "setDefaultCashAccount"
  | "setHouseholdRelationship"
  | "setStatePension"
  | "setBirthMonth"
> {
  return {
    addHouseholdMember: (displayName) =>
      mutate("household member added", (api) =>
        api.addHouseholdMember({ displayName }),
      ),
    renameHouseholdMember: (memberId, displayName) =>
      mutate("household member renamed", (api) =>
        api.renameHouseholdMember({ memberId, displayName }),
      ),
    setDefaultCashAccount: (input) =>
      mutate("default cash account updated", (api) =>
        api.setDefaultCashAccount(input),
      ),
    setHouseholdRelationship: (input) =>
      mutate("household relationship updated", (api) =>
        api.setHouseholdRelationship(input),
      ),
    setStatePension: (input) =>
      mutate("State Pension forecast changed", (api) =>
        api.setStatePension(input),
      ),
    setBirthMonth: (input) =>
      mutate("birth month changed", (api) => api.setBirthMonth(input)),
  };
}

function importActions(
  mutate: ReturnType<typeof createAssetTrackerCommandAdapter>["run"],
): Pick<
  AssetTrackerActions,
  | "mergeAccountBalances"
  | "importAccountHistory"
  | "importIncomeHistory"
  | "importSalaryHistory"
> {
  return {
    mergeAccountBalances: (input) =>
      mutate("account balances imported", (api) =>
        api.mergeAccountBalances(input),
      ),
    importAccountHistory: (input) =>
      mutate("account history imported", (api) =>
        api.importAccountHistory(input),
      ),
    importIncomeHistory: (input) =>
      mutate("income history imported", (api) =>
        api.importIncomeHistory(input),
      ),
    importSalaryHistory: (input) =>
      mutate("salary history imported", (api) =>
        api.importSalaryHistory(input),
      ),
  };
}

function useWorkspaceAdapter(mode: WorkspaceMode) {
  const [store] = useState(createAssetTrackerStore);
  const adapter = useMemo(
    () =>
      createAssetTrackerCommandAdapter(
        store,
        mode === "local" ? undefined : () => createDurableAssetTrackerApi(mode),
        mode !== "local",
      ),
    [store, mode],
  );

  useEffect(() => {
    void adapter.load();
    return adapter.dispose;
  }, [adapter]);

  return { store, adapter };
}

export function AssetTrackerProvider({
  children,
  mode = "local",
}: AssetTrackerProviderProps) {
  const { store, adapter } = useWorkspaceAdapter(mode);
  const actions = useMemo<AssetTrackerActions>(() => {
    const mutate = adapter.run;
    const currentData = () => selectAssetTrackerData(store.getState());
    const currentViews = () => selectAssetTrackerViews(store.getState());
    return {
      retryLocalData: () => {
        void adapter.load();
      },
      createAccount: (input) =>
        mutate("account created", (api) => api.createAccount(input)),
      recordBalance: (input) =>
        mutate("balance recorded", (api) => api.recordBalance(input)),
      recordTransfer: (input) =>
        mutate("transfer recorded", (api) => api.recordTransfer(input)),
      closeAccount: (accountId, transferToAccountId) =>
        mutate("account closed", (api) =>
          api.closeAccount({
            accountId,
            closedAt: todayIsoDate(),
            transferToAccountId,
          }),
        ),
      clearAccountHistory: (input) =>
        mutate("account history cleared", (api) =>
          api.clearAccountHistory(input),
        ),
      deleteSnapshot: (input) =>
        mutate("snapshot deleted", (api) => api.deleteSnapshot(input)),
      deleteCapitalFlow: (input) =>
        mutate("capital flow deleted", (api) => api.deleteCapitalFlow(input)),
      ...importActions(mutate),
      acceptHmrcImport: (input) =>
        mutate("HMRC import accepted", (api) => api.acceptHmrcImport(input)),
      saveSalaryRecord: (input) =>
        mutate("salary record saved", (api) => api.saveSalaryRecord(input)),
      deleteSalaryRecord: (input) =>
        mutate("salary record deleted", (api) => api.deleteSalaryRecord(input)),
      saveTaxSetup: (input) =>
        mutate("tax setup saved", (api) => api.saveTaxSetup(input)),
      clearIncomeHistory: () =>
        mutate("income history cleared", (api) => api.clearIncomeHistory()),
      addRecurringFlow: (input) =>
        mutate("recurring flow added", (api) => api.addRecurringFlow(input)),
      createPlanningCase: (input) =>
        mutate("planning case created", (api) => api.createPlanningCase(input)),
      addPlanningChecklistItem: (input) =>
        mutate("planning checklist item added", (api) =>
          api.addPlanningChecklistItem(input),
        ),
      setPlanningChecklistItemStatus: (input) =>
        mutate("planning checklist status changed", (api) =>
          api.setPlanningChecklistItemStatus(input),
        ),
      addCommitment: (input) =>
        mutate("commitment added", (api) => api.addCommitment(input)),
      addCashFlowDecision: (input) =>
        mutate("cash-flow decision added", (api) =>
          api.addCashFlowDecision(input),
        ),
      updateCashFlowDecision: (input) =>
        mutate("cash-flow decision updated", (api) =>
          api.updateCashFlowDecision(input),
        ),
      setCashFlowDecisionStatus: (id, status) =>
        mutate("cash-flow decision status changed", (api) =>
          api.setCashFlowDecisionStatus({ id, status }),
        ),
      setCommitmentStatus: (id, status) =>
        mutate("commitment status changed", (api) =>
          api.setCommitmentStatus({ id, status }),
        ),
      recordActualCashFlow: (input) =>
        mutate("actual cash flow recorded", (api) =>
          api.recordActualCashFlow(input),
        ),
      deleteFutureCashFlow: (id) =>
        mutate("future cash flow deleted", (api) =>
          api.deleteFutureCashFlow({ id }),
        ),
      createForecastAssumptionSet: (input) =>
        mutate("forecast assumption set created", (api) =>
          api.createForecastAssumptionSet(input),
        ),
      addForecastAssumption: (input) =>
        mutate("forecast assumption added", (api) =>
          api.addForecastAssumption(input),
        ),
      versionForecastAssumptionSet: (id) =>
        mutate("forecast assumption set versioned", (api) =>
          api.versionForecastAssumptionSet({ id }),
        ),
      deleteForecastAssumption: (setId, assumptionId) =>
        mutate("forecast assumption deleted", (api) =>
          api.deleteForecastAssumption({ setId, assumptionId }),
        ),
      addPlannedExpenditure: (input) =>
        mutate("planned expenditure added", (api) =>
          api.addPlannedExpenditure(input),
        ),
      deleteRecurringFlow: (id) =>
        mutate("recurring flow deleted", (api) =>
          api.deleteRecurringFlow({ id }),
        ),
      deletePlannedExpenditure: (id) =>
        mutate("planned expenditure deleted", (api) =>
          api.deletePlannedExpenditure({ id }),
        ),
      materializeFlow: (flowId) =>
        mutate("recurring flow materialized", (api) =>
          api.materializeFlow({ flowId, throughDate: todayIsoDate() }),
        ),
      setExpectedReturn: (input) =>
        mutate("expected return changed", (api) =>
          api.setExpectedReturn(input),
        ),
      setAccountWrapper: (input) =>
        mutate("account wrapper changed", (api) =>
          api.setAccountWrapper(input),
        ),
      setAccountLiquidity: (input) =>
        mutate("account liquidity changed", (api) =>
          api.setAccountLiquidity(input),
        ),
      setPropertyProfile: (edit) =>
        mutate("property details changed", (api) =>
          api.setPropertyProfile(edit),
        ),
      setMortgageTerms: (input) =>
        mutate("mortgage terms changed", (api) => api.setMortgageTerms(input)),
      setPropertyValueSelection: (input) =>
        mutate("property value selection changed", (api) =>
          api.setPropertyValueSelection(input),
        ),
      setInflation: (rate) =>
        mutate("inflation changed", (api) => api.setInflation({ rate })),
      setBaseCurrency: (currency) =>
        mutate("base currency changed", (api) =>
          api.setBaseCurrency({ currency }),
        ),
      setWithdrawalRate: (rate) =>
        mutate("withdrawal rate changed", (api) =>
          api.setWithdrawalRate({ rate }),
        ),
      saveMortgageScenario: (input) =>
        mutate("mortgage scenario saved", (api) =>
          api.saveMortgageScenario(input),
        ),
      createDecisionRecord: (input) =>
        mutate("decision record created", (api) =>
          api.createDecisionRecord(input),
        ),
      adoptDecisionForecast: (input) =>
        mutate("decision forecast adopted", (api) =>
          api.adoptDecisionForecast(
            currentViews().buildAdoptedDecisionForecast(input),
          ),
        ),
      revisitAdoptedDecision: (input) =>
        mutate("adopted decision revisited", (api) =>
          api.revisitAdoptedDecision(input),
        ),
      recordDecisionObservation: (input) =>
        mutate("decision observation recorded", (api) =>
          api.recordDecisionObservation(input),
        ),
      addDecisionInterpretation: (input) =>
        mutate("decision interpretation added", (api) =>
          api.addDecisionInterpretation(input),
        ),
      savePosition: (input) =>
        mutate("loan or equity updated", (api) => api.savePosition(input)),
      ...planActions(mutate),
      saveEmergencyFundPlan: (input) =>
        mutate("emergency fund plan saved", (api) =>
          api.saveEmergencyFundPlan(input),
        ),
      saveSpendingBaseline: (input) =>
        mutate("spending baseline saved", (api) =>
          api.saveSpendingBaseline(input),
        ),
      saveConsultancyComparison: (input) =>
        mutate("consultancy comparison saved", (api) =>
          api.saveConsultancyComparison(input),
        ),
      saveJobMoveScenario: (input) =>
        mutate("job-move scenario saved", (api) =>
          api.saveJobMoveScenario(input),
        ),
      duplicateJobMoveScenario: (id) =>
        mutate("job-move scenario duplicated", (api) =>
          api.duplicateJobMoveScenario({ id }),
        ),
      deleteJobMoveScenario: (id) =>
        mutate("job-move scenario deleted", (api) =>
          api.deleteJobMoveScenario({ id }),
        ),
      setNetWorthTarget: (target, inTodaysMoney) =>
        mutate("net-worth target changed", (api) =>
          api.setNetWorthTarget({ target, inTodaysMoney }),
        ),
      ...profileActions(mutate),
      setActiveHouseholdScope: (scope) =>
        mutate("household scope changed", (api) =>
          api.setActiveHouseholdScope(scope),
        ),
      setAccountOwnership: (accountId, ownership) =>
        mutate("account ownership changed", (api) =>
          api.setAccountOwnership({ accountId, ownership }),
        ),
      clearData: () => mutate("all data cleared", (api) => api.clear()),
      resetData: () => adapter.reset((api) => api.reset()),
      downloadBackup: async () => {
        // Another tab may have saved since this provider last loaded.
        const { data } = await adapter.getApi().load();
        downloadFile(
          `assettracker-backup-${todayIsoDate()}.json`,
          JSON.stringify(createAssetTrackerBackup(data), null, 2),
          "application/json",
        );
      },
      exportCsv: () =>
        downloadFile(
          `assettracker-balances-${todayIsoDate()}.csv`,
          toBalancesCsv(currentData()),
          "text/csv",
        ),
      exportTaxEstimate: () => downloadTaxEstimate(currentViews().taxEstimate),
      previewBackup: async (file) => {
        const raw = JSON.parse(await file.text());
        const { data } = await adapter.getApi().load();
        return previewAssetTrackerBackup(data, raw);
      },
      restoreBackup: (backup) =>
        mutate("backup restored", (api) => api.restoreBackup(backup)),
    };
  }, [adapter, store]);

  return (
    <ReduxProvider store={store}>
      <AssetTrackerContext.Provider value={actions}>
        {children}
      </AssetTrackerContext.Provider>
    </ReduxProvider>
  );
}

export function useAssetTracker<Result>(
  selector: (tracker: AssetTrackerContextValue) => Result,
): Result;
export function useAssetTracker(): AssetTrackerContextValue;
export function useAssetTracker<Result>(
  selector?: (tracker: AssetTrackerContextValue) => Result,
): AssetTrackerContextValue | Result {
  const context = useContext(AssetTrackerContext);
  if (!context) {
    throw new Error(
      "useAssetTracker must be used within an AssetTrackerProvider",
    );
  }
  return useAssetTrackerSelector((state) => {
    const tracker: AssetTrackerContextValue = {
      ...selectAssetTrackerViews(state),
      hasLocalChanges: selectHasLocalChanges(state),
      localDataStatus: selectLocalDataStatus(state),
      localDataError: selectLocalDataError(state),
      ...context,
    };
    return selector == null ? tracker : selector(tracker);
  }, shallowEqual);
}
