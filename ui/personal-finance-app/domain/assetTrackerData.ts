import {
  FundScenarioSchema,
  fundLinkIssue,
  HouseholdScenarioSchema,
  SavingScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import { PositionSchema } from "personal-finance-contracts/positions";
import { z } from "zod";
import { AccountContentSchema } from "./account";
import { BalanceSnapshotSchema } from "./balanceSnapshot";
import {
  AccountOwnershipRecordSchema,
  CompanyEquityValuationSchema,
  EntityObligationSchema,
  EntityTransferSchema,
  FinancialEntityRecordSchema,
  migrateLegacyBusinessWealth,
  ShareOwnershipInterestSchema,
} from "./businessWealth";
import { CapitalFlowSchema } from "./capitalFlow";
import { CurrencySchema, DEFAULT_BASE_CURRENCY } from "./currency";
import { FinancialDecisionRecordSchema } from "./decisionRecord";
import { EmergencyFundPlanSchema } from "./emergencyFund";
import {
  FutureCashFlowSchema,
  legacyPlannedExpenditureToCommitment,
  PlanningCaseSchema,
} from "./futureCashFlow";
import {
  HmrcEmploymentLabelSchema,
  HmrcEmploymentObservationSchema,
} from "./hmrcStaticImport";
import {
  defaultHouseholdFields,
  HouseholdOwnershipIndexSchema,
  HouseholdSchema,
  migrateHouseholdOwnership,
} from "./household";
import { IncomeRecordSchema } from "./incomeRecord";
import { JobMoveScenarioSchema } from "./jobMoveScenario";
import { PositiveMoneySchema } from "./money";
import { MortgageScenarioSchema } from "./mortgageCalculator";
import { PlannedExpenditureSchema } from "./plannedExpenditure";
import { positionLinkError } from "./positionEdits";
import { PropertyComparableSearchDefinitionSchema } from "./propertyComparables";
import { PropertyIndexHistoryDefinitionSchema } from "./propertyIndexHistory";
import { StoredRecurringFlowSchema } from "./recurringFlow";
import {
  RetirementPlanSchema,
  validRetirementProperty,
} from "./retirementPlan";
import { SalaryHistoryRecordSchema } from "./salaryHistory";
import { HouseholdSoleTraderScenarioSchema } from "./soleTraderScenario";
import {
  StoredForecastAssumptionSetSchema,
  StoredSpendingBaselineSchema,
} from "./storedForecastInputs";
import { TaxPositionDataSchema } from "./taxPosition";
import { TransferSchema } from "./transfer";
import {
  ExchangeRateObservationSchema,
  HoldingObservationSchema,
  InstrumentSchema,
  PriceObservationSchema,
} from "./valuation";

/**
 * The full serializable state of a user's tracker. This is the unit of
 * persistence: today it round-trips through browser storage and JSON
 * export/import; a future backend maps the same domain concepts to PostgreSQL.
 *
 * New collections default to empty so data saved by earlier versions still
 * parses as the model evolves.
 */
export const DEFAULT_EXPECTED_INFLATION = 0.025;
export const DEFAULT_WITHDRAWAL_RATE = 0.04;
export const DEFAULT_VALUATION_MAX_AGE_DAYS = 7;

export { AssetTrackerDataError } from "./assetTrackerError";

export const AssetTrackerSettingsSchema = z.object({
  /** Used to express projected values and rates in today's money */
  expectedAnnualInflation: z.number().gt(-1),
  /** The net worth the user is aiming for, e.g. an FI number */
  targetNetWorth: z
    .union([
      PositiveMoneySchema,
      z
        .number()
        .positive()
        .transform((amount) => ({
          amount,
          currency: DEFAULT_BASE_CURRENCY,
        })),
    ])
    .optional(),
  /** When true the target is in today's money, so inflation must be beaten */
  targetNetWorthIsReal: z.boolean().optional(),
  /** Sustainable annual portfolio withdrawal used to derive the FI target */
  withdrawalRate: z.number().positive().max(1).default(DEFAULT_WITHDRAWAL_RATE),
  /** Currency used by every household-level total and projection. */
  baseCurrency: CurrencySchema.default(DEFAULT_BASE_CURRENCY),
  /** Old observations stop portfolio totals rather than silently carrying on. */
  valuationMaxAgeDays: z
    .number()
    .int()
    .nonnegative()
    .default(DEFAULT_VALUATION_MAX_AGE_DAYS),
});
export type AssetTrackerSettings = z.infer<typeof AssetTrackerSettingsSchema>;

const workspaceFields = z.object({
  /** Local storage generation, replaced on restore and excluded from backups. */
  localDatasetId: z.uuid().optional(),
  accounts: z.array(AccountContentSchema),
  snapshots: z.array(BalanceSnapshotSchema),
  positions: z.array(PositionSchema).optional(),
  capitalFlows: z.array(CapitalFlowSchema).default([]),
  incomeHistory: z.array(IncomeRecordSchema).default([]),
  salaryHistory: z.array(SalaryHistoryRecordSchema).default([]),
  hmrcEmploymentObservations: z
    .array(HmrcEmploymentObservationSchema)
    .optional(),
  hmrcEmploymentLabels: z.array(HmrcEmploymentLabelSchema).optional(),
  jobMoveScenarios: z.array(JobMoveScenarioSchema).optional(),
  householdScenarios: z.array(HouseholdScenarioSchema).max(100).optional(),
  savingScenarios: z.array(SavingScenarioSchema).max(100).optional(),
  fundScenarios: z.array(FundScenarioSchema).max(100).optional(),
  retirementDraft: RetirementPlanSchema.optional(),
  transfers: z.array(TransferSchema).default([]),
  recurringFlows: z.array(StoredRecurringFlowSchema).default([]),
  plannedExpenditures: z.array(PlannedExpenditureSchema).default([]),
  planningCases: z.array(PlanningCaseSchema).default([]),
  futureCashFlows: z.array(FutureCashFlowSchema).default([]),
  forecastAssumptionSets: z
    .array(StoredForecastAssumptionSetSchema)
    .default([]),
  spendingBaselines: z.array(StoredSpendingBaselineSchema).optional(),
  emergencyFundPlans: z.array(EmergencyFundPlanSchema).optional(),
  mortgageScenarios: z.array(MortgageScenarioSchema).optional(),
  decisionRecords: z.array(FinancialDecisionRecordSchema).optional(),
  instruments: z.array(InstrumentSchema).optional(),
  holdingObservations: z.array(HoldingObservationSchema).optional(),
  priceObservations: z.array(PriceObservationSchema).optional(),
  exchangeRateObservations: z.array(ExchangeRateObservationSchema).optional(),
  propertyIndexHistories: z
    .array(PropertyIndexHistoryDefinitionSchema)
    .optional(),
  propertyComparableSearches: z
    .array(PropertyComparableSearchDefinitionSchema)
    .optional(),
  household: HouseholdSchema.default(() => defaultHouseholdFields().household),
  ownership: HouseholdOwnershipIndexSchema.default(
    () => defaultHouseholdFields().ownership,
  ),
  financialEntities: z.array(FinancialEntityRecordSchema).default([]),
  accountOwnerships: z.array(AccountOwnershipRecordSchema).default([]),
  shareOwnershipInterests: z.array(ShareOwnershipInterestSchema).default([]),
  entityObligations: z.array(EntityObligationSchema).default([]),
  entityTransfers: z.array(EntityTransferSchema).default([]),
  companyEquityValuations: z.array(CompanyEquityValuationSchema).default([]),
  taxPosition: TaxPositionDataSchema.optional(),
  soleTraderScenarios: z.array(HouseholdSoleTraderScenarioSchema).optional(),
  settings: AssetTrackerSettingsSchema.default({
    expectedAnnualInflation: DEFAULT_EXPECTED_INFLATION,
    withdrawalRate: DEFAULT_WITHDRAWAL_RATE,
    baseCurrency: DEFAULT_BASE_CURRENCY,
    valuationMaxAgeDays: DEFAULT_VALUATION_MAX_AGE_DAYS,
  }),
});

export const DemoReferenceSchema = workspaceFields.pick({
  instruments: true,
  holdingObservations: true,
  priceObservations: true,
  propertyComparableSearches: true,
  soleTraderScenarios: true,
});

const WorkspaceSchema = workspaceFields.transform((data) => {
  const accountCurrencies = new Map(
    data.accounts.map((account) => [account.id, account.currency]),
  );
  const recurringFlows = data.recurringFlows.map((flow) => {
    const sourceCurrency =
      flow.fromAccountId == null
        ? undefined
        : accountCurrencies.get(flow.fromAccountId);
    const destinationCurrency =
      flow.toAccountId == null
        ? undefined
        : accountCurrencies.get(flow.toAccountId);
    const currency =
      sourceCurrency ??
      (flow.conversion == null ? destinationCurrency : undefined) ??
      flow.currency;
    return currency === flow.currency ? flow : { ...flow, currency };
  });
  const futureCashFlowIds = new Set(
    data.futureCashFlows.map((record) => record.id),
  );
  const migratedPlannedExpenditures = data.plannedExpenditures.flatMap(
    (expenditure) => {
      if (futureCashFlowIds.has(expenditure.id)) return [];
      const currency =
        accountCurrencies.get(expenditure.fromAccountId) ??
        data.settings.baseCurrency;
      return [legacyPlannedExpenditureToCommitment(expenditure, currency)];
    },
  );
  const householdData = migrateHouseholdOwnership({
    ...data,
    recurringFlows,
    futureCashFlows: [...data.futureCashFlows, ...migratedPlannedExpenditures],
  });
  return migrateLegacyBusinessWealth(householdData);
});

export type AssetTrackerData = z.infer<typeof WorkspaceSchema>;

export function hasPropertyProfiles(data: AssetTrackerData) {
  return data.accounts.some((a) => a.propertyProfile != null);
}

export function hasHousingRentAssumptions(data: AssetTrackerData) {
  return (
    data.householdScenarios?.some((scenario) =>
      scenario.events?.some(
        (event) => event.kind === "move" && event.monthlyRent != null,
      ),
    ) ?? false
  );
}

export function hasSameMonthRoleBreaks(data: AssetTrackerData) {
  return (
    data.householdScenarios?.some((scenario) => {
      const events = [...(scenario.events ?? [])].sort((a, b) =>
        a.date.localeCompare(b.date),
      );
      return events.some(
        (event, index) =>
          event.kind === "break" &&
          events
            .slice(0, index)
            .some(
              (previous) =>
                "memberId" in previous &&
                previous.memberId === event.memberId &&
                previous.kind !== "break" &&
                previous.date.slice(0, 7) === event.date.slice(0, 7),
            ),
      );
    }) ?? false
  );
}

export function hasSavedFiProjection(data: AssetTrackerData) {
  return data.decisionRecords?.some(
    (record) =>
      record.kind === "adopted-forecast" && record.fiProjection != null,
  );
}

// Older readers strip these fields when writing back an otherwise valid dataset.
export function hasPayrollSettings(data: AssetTrackerData) {
  return (
    data.household.members.some((m) => m.defaultCashAccountId) ||
    data.retirementDraft?.continueEstimatedPayroll === true ||
    data.taxPosition?.income.some(
      (row) => row.nationalInsurancePayPence != null,
    )
  );
}

function validateTimelines(data: AssetTrackerData, ctx: z.RefinementCtx) {
  const timelines = data.householdScenarios ?? [];
  const byId = new Map(timelines.map((s) => [s.id, s]));
  const people = new Set(data.household.members.map((m) => m.id));
  for (const timeline of timelines) {
    if (!timeline.compareId) continue;
    const other = byId.get(timeline.compareId);
    if (
      !other ||
      other.id === timeline.id ||
      other.currency !== timeline.currency ||
      other.scopeMemberId !== timeline.scopeMemberId
    )
      ctx.addIssue({
        code: "custom",
        path: ["householdScenarios"],
        message: "Choose another timeline in the same view.",
      });
  }
  if (
    byId.size !== timelines.length ||
    timelines.some((s) =>
      s.members.some((person) => !people.has(person.memberId)),
    )
  )
    ctx.addIssue({
      code: "custom",
      path: ["householdScenarios"],
      message:
        "Household timelines need unique IDs and known household members.",
    });
}

export const AssetTrackerDataSchema = WorkspaceSchema.superRefine(
  (data, ctx) => {
    const message = positionLinkError(data);
    if (message) ctx.addIssue({ code: "custom", path: ["positions"], message });
    validateTimelines(data, ctx);
    const ids = new Set<string>();
    for (const scenario of data.savingScenarios ?? []) {
      if (
        ids.has(scenario.id) ||
        !data.household.members.some((m) => m.id === scenario.memberId)
      )
        ctx.addIssue({
          code: "custom",
          path: ["savingScenarios"],
          message: "Saving scenarios need unique IDs and a household member.",
        });
      ids.add(scenario.id);
    }
    const fundIds = new Set<string>();
    for (const scenario of data.fundScenarios ?? []) {
      if (
        fundIds.has(scenario.id) ||
        !data.household.members.some(
          (member) => member.id === scenario.memberId,
        )
      )
        ctx.addIssue({
          code: "custom",
          path: ["fundScenarios"],
          message:
            "Taxable fund comparisons need unique IDs and a household member.",
        });
      fundIds.add(scenario.id);
    }
    const fundIssue = fundLinkIssue(data.fundScenarios ?? []);
    if (fundIssue)
      ctx.addIssue({
        code: "custom",
        path: ["fundScenarios"],
        message: fundIssue,
      });
    if (!validRetirementProperty(data))
      ctx.addIssue({
        code: "custom",
        path: ["retirementDraft", "housingPropertyId"],
        message: "Choose a household property in the retirement plan currency.",
      });
  },
);
