import type { FundScenario, SavingScenario, HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import type { PropertyIndexHistoryDefinition } from "personal-finance-contracts/property-history";
import type { PlannerDraft, RetirementStressDraft } from "personal-finance-contracts/planner-drafts";
import type { ForeignExchangeDecisionRecord } from "personal-finance-contracts/foreign-exchange";
import type { JobMoveScenario } from "personal-finance-contracts/job-move-scenarios";
import type { TaxPositionData } from "personal-finance-contracts/tax-position";
import { and, asc, eq } from "drizzle-orm";
import { EmergencyFundPlanSchema, type EmergencyFundPlan } from "personal-finance-contracts/emergency-fund";
import type { ForecastAssumptionSet, SpendingBaseline } from "personal-finance-contracts/forecast-inputs";
import { FutureCashFlowSchema, type FutureCashFlow } from "personal-finance-contracts/future-cash-flow";
import {
  PlanningCaseSchema,
  type PlanningCase,
  validatePlanningCaseChecklistStructure,
} from "planning-case-domain";
import type { RuntimeDatabase, RuntimeWriter } from "./connection";
import { readDecisionRecords, readMortgageScenarios, saveDecisionLedger, type DecisionLedger } from "./decision-repository";
import {
  FinanceValidationError,
  requireHouseholdReadRevision,
  runHouseholdResourceCommand,
  type FinanceCommandDatabase,
  type RevisionCommand,
} from "./finance-repository";
import {
  appendSpendingBaseline,
  forecastInputOwners,
  ownershipFromRows,
  ownershipRows,
  readForecastAssumptionSets,
  readSpendingBaselines,
  saveForecastAssumptionSets,
} from "./forecast-repository";
import {
  emergencyFundAccountPolicy,
  emergencyFundCoverage,
  emergencyFundMissingData,
  emergencyFundPlan,
  emergencyFundStressScenario,
  futureCashFlowActual,
  futureCashFlowBreakdown,
  futureCashFlowDeduction,
  futureCashFlowGroup,
  futureCashFlowGroupCost,
  futureCashFlowLabel,
  futureCashFlowLineage,
  futureCashFlowOwner,
  futureCashFlowPlan,
  futureCashFlowReference,
  futureCashFlowStage,
  planningCaseLabel,
  planningCasePlan,
  planningChecklistChange,
  planningChecklistDependency,
  planningChecklistItem,
  planningChecklistLink,
} from "./planning-schema";
import {
  allById,
  appendPlan,
  childrenByPlan,
  groupRows,
  insertPlanningRows,
  planRows,
  planScope,
  planningAccounts,
  requirePlanningAccount,
  saveChangedPlans,
  storedId,
  type Accounts,
  type PlanKey,
  type PlanRow,
  type ReadDatabase,
} from "./planning-versions";
import { financialAccount, financialEntity } from "./project-schema";
import { readPropertyHistories, savePropertyHistories } from "./property-history-repository";
import { readGrowthDraft, readRetirementDraft, saveGrowthDraft, saveRetirementDraft } from "./planner-draft-repository";
import {
  readFundScenarios, saveFundScenarios, readSavingScenarios, saveSavingScenarios, readHouseholdScenarios, saveHouseholdScenarios, readFxDecisions, readJobMoveScenarios, readTaxPosition, saveFxDecisions,
  saveJobMoveScenarios, saveTaxPosition, validateScenarioFlowReferences,
} from "./scenario-repository";

export type CashFlowPlanning = {
  futureCashFlows: FutureCashFlow[];
  planningCases: PlanningCase[];
};

export type HouseholdPlanning = CashFlowPlanning & DecisionLedger & {
  emergencyFundPlans: EmergencyFundPlan[];
  forecastAssumptionSets: ForecastAssumptionSet[];
  spendingBaselines: SpendingBaseline[];
  foreignExchangeDecisions: ForeignExchangeDecisionRecord[];
  jobMoveScenarios: JobMoveScenario[];
  taxPosition?: TaxPositionData;
  growthDraft?: PlannerDraft;
  retirementDraft?: RetirementStressDraft;
  householdScenarios?: HouseholdScenario[];
  savingScenarios?: SavingScenario[];
  fundScenarios?: FundScenario[];
  propertyIndexHistories?: PropertyIndexHistoryDefinition[];
};

export type SaveHouseholdPlanningCommand = RevisionCommand & {
  operation: "planning.save";
  cashFlowPlanning?: CashFlowPlanning;
  decisionLedger?: DecisionLedger;
  forecastAssumptionSets?: ForecastAssumptionSet[];
  reserveVersions?: EmergencyFundPlan[];
  spendingBaseline?: SpendingBaseline;
  foreignExchangeDecisions?: ForeignExchangeDecisionRecord[];
  jobMoveScenarios?: JobMoveScenario[];
  taxPosition?: TaxPositionData;
  growthDraft?: PlannerDraft;
  retirementDraft?: RetirementStressDraft;
  householdScenarios?: HouseholdScenario[];
  savingScenarios?: SavingScenario[];
  fundScenarios?: FundScenario[];
  propertyIndexHistories?: PropertyIndexHistoryDefinition[];
};

function cashFlowStage(
  row: typeof futureCashFlowStage.$inferSelect,
  accountId: string,
  children: Awaited<ReturnType<typeof cashFlowChildren>>,
) {
  const { planId, id } = row;
  const stageKey = childKey(planId, id);
  const actuals = children.actuals.get(stageKey) ?? [];
  const breakdown = children.breakdowns.get(stageKey)?.[0];
  const endpoints = row.direction === "payment" ? { fromAccountId: accountId } : { toAccountId: accountId };
  return {
    id,
    name: row.name ?? undefined,
    direction: row.direction,
    ...endpoints,
    amount: row.expectedAmount,
    dueDate: row.expectedDate,
    expectedAmount: row.expectedAmount,
    expectedDate: row.expectedDate,
    groupId: row.groupId ?? undefined,
    earliestDate: row.earliestDate ?? undefined,
    latestDate: row.latestDate ?? undefined,
    minimumAmount: row.minimumAmount ?? undefined,
    maximumAmount: row.maximumAmount ?? undefined,
    actuals: actuals.map(({ id, date, direction, amount }) => ({ id, date, direction, amount })),
    amountBreakdown: breakdown && {
      grossAmount: breakdown.grossAmount,
      taxAmount: breakdown.taxAmount,
      feeAmount: breakdown.feeAmount,
      netAmount: breakdown.netAmount,
      sourceNotes: breakdown.sourceNotes ?? undefined,
      deductions: (children.deductions.get(stageKey) ?? []).map(({ label, amount }) => ({ label, amount })),
      calculationLineage: (children.lineage.get(stageKey) ?? []).map(({ detail }) => detail),
    },
  };
}

function childKey(planId: string, childId: string): string {
  return `${planId}:${childId}`;
}

async function cashFlowChildren(db: ReadDatabase, householdId: string, ids: string[]) {
  const [actuals, breakdowns, deductions, lineage, groups, costs] = await Promise.all([
    db
      .select()
      .from(futureCashFlowActual)
      .where(planScope(futureCashFlowActual, householdId, ids))
      .orderBy(futureCashFlowActual.ordinal),
    db
      .select()
      .from(futureCashFlowBreakdown)
      .where(planScope(futureCashFlowBreakdown, householdId, ids)),
    db
      .select()
      .from(futureCashFlowDeduction)
      .where(planScope(futureCashFlowDeduction, householdId, ids))
      .orderBy(futureCashFlowDeduction.ordinal),
    db
      .select()
      .from(futureCashFlowLineage)
      .where(planScope(futureCashFlowLineage, householdId, ids))
      .orderBy(futureCashFlowLineage.ordinal),
    db
      .select()
      .from(futureCashFlowGroup)
      .where(planScope(futureCashFlowGroup, householdId, ids))
      .orderBy(futureCashFlowGroup.ordinal),
    db
      .select()
      .from(futureCashFlowGroupCost)
      .where(planScope(futureCashFlowGroupCost, householdId, ids))
      .orderBy(futureCashFlowGroupCost.ordinal),
  ]);
  return {
    actuals: groupRows(actuals, (row) => childKey(row.planId, row.stageId)),
    breakdowns: groupRows(breakdowns, (row) => childKey(row.planId, row.stageId)),
    deductions: groupRows(deductions, (row) => childKey(row.planId, row.stageId)),
    lineage: groupRows(lineage, (row) => childKey(row.planId, row.stageId)),
    groups: childrenByPlan(groups),
    costs: groupRows(costs, (row) => childKey(row.planId, row.groupId)),
  };
}

async function readCashFlows(
  db: ReadDatabase,
  householdId: string,
  versions: PlanRow[],
): Promise<FutureCashFlow[]> {
  const active = versions.filter((plan) => !plan.isDeleted);
  if (active.length === 0) return [];
  const ids = active.map(({ id }) => id);
  const [plans, labels, stages, references, children, owners] = await Promise.all([
    db
      .select()
      .from(futureCashFlowPlan)
      .where(planScope(futureCashFlowPlan, householdId, ids)),
    db
      .select()
      .from(futureCashFlowLabel)
      .where(planScope(futureCashFlowLabel, householdId, ids))
      .orderBy(futureCashFlowLabel.ordinal),
    db
      .select({ stage: futureCashFlowStage, accountId: financialAccount.externalKey })
      .from(futureCashFlowStage)
      .innerJoin(
        financialAccount,
        and(
          eq(financialAccount.householdId, futureCashFlowStage.householdId),
          eq(financialAccount.id, futureCashFlowStage.accountId),
        ),
      )
      .where(planScope(futureCashFlowStage, householdId, ids))
      .orderBy(futureCashFlowStage.ordinal),
    db
      .select()
      .from(futureCashFlowReference)
      .where(planScope(futureCashFlowReference, householdId, ids))
      .orderBy(futureCashFlowReference.ordinal),
    cashFlowChildren(db, householdId, ids),
    db
      .select({ planId: futureCashFlowOwner.planId, memberId: financialEntity.externalKey, share: futureCashFlowOwner.share })
      .from(futureCashFlowOwner)
      .innerJoin(financialEntity, and(
        eq(financialEntity.householdId, futureCashFlowOwner.householdId),
        eq(financialEntity.id, futureCashFlowOwner.entityId),
      ))
      .where(planScope(futureCashFlowOwner, householdId, ids))
      .orderBy(futureCashFlowOwner.ordinal),
  ]);
  const versionById = new Map(active.map((plan) => [plan.id, plan]));
  const ownersByPlan = childrenByPlan(owners);
  const labelsByPlan = childrenByPlan(labels);
  const stagesByPlan = groupRows(stages, ({ stage }) => stage.planId);
  const referencesByPlan = childrenByPlan(references);
  return plans
    .map((plan) => {
      const planRefs = referencesByPlan.get(plan.planId) ?? [];
      const shares = ownersByPlan.get(plan.planId);
      return FutureCashFlowSchema.parse({
        ...plan,
        ...(shares ? { costSharing: ownershipFromRows(shares) } : {}),
        id: storedId(versionById.get(plan.planId)),
        description: plan.description ?? undefined,
        planningCaseId: plan.planningCaseId ?? undefined,
        notes: plan.notes ?? undefined,
        counterparty: plan.counterparty ?? undefined,
        importance: plan.importance ?? undefined,
        confidence: plan.confidence ?? undefined,
        labels: labelsByPlan.get(plan.planId)?.map(({ label }) => label) ?? [],
        stages:
          stagesByPlan
            .get(plan.planId)
            ?.map(({ stage, accountId }) => cashFlowStage(stage, accountId, children)) ?? [],
        dependencyIds: planRefs.filter(({ kind }) => kind === "dependency").map(({ targetId }) => targetId),
        alternativeToIds: planRefs
          .filter(({ kind }) => kind === "alternative")
          .map(({ targetId }) => targetId),
        groups: children.groups.get(plan.planId)?.map(({ id, name, status }) => ({
          id,
          name,
          status,
          unresolvedCosts: children.costs
            .get(childKey(plan.planId, id))
            ?.map(({ id, name, amount, date }) => ({
              id,
              name,
              amount: amount ?? undefined,
              date: date ?? undefined,
            })),
        })),
      });
    })
    .toSorted((a, b) => a.id.localeCompare(b.id));
}

function storedSchedule(item: typeof planningChecklistItem.$inferSelect) {
  if (item.dueDate != null) return { kind: "due_date", dueDate: item.dueDate };
  if (item.startsOn != null) return { kind: "date_range", startsOn: item.startsOn, endsOn: item.endsOn };
}

async function readCases(
  db: ReadDatabase,
  householdId: string,
  versions: PlanRow[],
): Promise<PlanningCase[]> {
  const active = versions.filter((plan) => !plan.isDeleted);
  if (active.length === 0) return [];
  const ids = active.map(({ id }) => id);
  const [plans, labels, items, dependencies, links, changes] = await Promise.all([
    db
      .select()
      .from(planningCasePlan)
      .where(planScope(planningCasePlan, householdId, ids)),
    db
      .select()
      .from(planningCaseLabel)
      .where(planScope(planningCaseLabel, householdId, ids))
      .orderBy(planningCaseLabel.ordinal),
    db
      .select()
      .from(planningChecklistItem)
      .where(planScope(planningChecklistItem, householdId, ids))
      .orderBy(planningChecklistItem.ordinal),
    db
      .select()
      .from(planningChecklistDependency)
      .where(planScope(planningChecklistDependency, householdId, ids))
      .orderBy(planningChecklistDependency.ordinal),
    db
      .select()
      .from(planningChecklistLink)
      .where(planScope(planningChecklistLink, householdId, ids))
      .orderBy(planningChecklistLink.ordinal),
    db
      .select()
      .from(planningChecklistChange)
      .where(planScope(planningChecklistChange, householdId, ids))
      .orderBy(planningChecklistChange.ordinal),
  ]);
  const versionById = new Map(active.map((plan) => [plan.id, plan]));
  const labelsByPlan = childrenByPlan(labels);
  const itemsByPlan = childrenByPlan(items);
  const dependenciesByItem = groupRows(dependencies, (row) => childKey(row.planId, row.itemId));
  const linksByItem = groupRows(links, (row) => childKey(row.planId, row.itemId));
  const changesByItem = groupRows(changes, (row) => childKey(row.planId, row.itemId));
  return plans
    .map((plan) =>
      PlanningCaseSchema.parse({
        id: storedId(versionById.get(plan.planId)),
        name: plan.name,
        description: plan.description ?? undefined,
        targetDate: plan.targetDate ?? undefined,
        labels: labelsByPlan.get(plan.planId)?.map(({ label }) => label) ?? [],
        checklistItems: (itemsByPlan.get(plan.planId) ?? []).map((item) => {
          const key = childKey(item.planId, item.id);
          const history = changesByItem.get(key) ?? [];
          return {
            ...item,
            description: item.description ?? undefined,
            notes: item.notes ?? undefined,
            externalLink: item.externalLink ?? undefined,
            status: history.at(-1)?.status,
            statusHistory: history.map(({ status, changedAt, changedBy }) => ({
              status,
              changedAt: new Date(changedAt).toISOString(),
              changedBy,
            })),
            schedule: storedSchedule(item),
            dependencyIds: dependenciesByItem.get(key)?.map(({ targetId }) => targetId) ?? [],
            financialLinks: linksByItem.get(key)?.map(({ kind, recordId }) => ({ kind, recordId })) ?? [],
          };
        }),
      }),
    )
    .toSorted((a, b) => a.id.localeCompare(b.id));
}

async function readReservePlans(
  db: ReadDatabase,
  householdId: string,
  versions: PlanRow[],
): Promise<EmergencyFundPlan[]> {
  if (versions.length === 0) return [];
  const ids = versions.map(({ id }) => id);
  const [plans, coverage, missing, policies, stress] = await Promise.all([
    db
      .select()
      .from(emergencyFundPlan)
      .where(planScope(emergencyFundPlan, householdId, ids)),
    db
      .select()
      .from(emergencyFundCoverage)
      .where(planScope(emergencyFundCoverage, householdId, ids))
      .orderBy(asc(emergencyFundCoverage.months)),
    db
      .select()
      .from(emergencyFundMissingData)
      .where(planScope(emergencyFundMissingData, householdId, ids))
      .orderBy(emergencyFundMissingData.ordinal),
    db
      .select({ policy: emergencyFundAccountPolicy, accountId: financialAccount.externalKey })
      .from(emergencyFundAccountPolicy)
      .innerJoin(
        financialAccount,
        and(
          eq(financialAccount.householdId, emergencyFundAccountPolicy.householdId),
          eq(financialAccount.id, emergencyFundAccountPolicy.accountId),
        ),
      )
      .where(planScope(emergencyFundAccountPolicy, householdId, ids))
      .orderBy(emergencyFundAccountPolicy.ordinal),
    db
      .select()
      .from(emergencyFundStressScenario)
      .where(planScope(emergencyFundStressScenario, householdId, ids))
      .orderBy(emergencyFundStressScenario.ordinal),
  ]);
  const planById = new Map(plans.map((plan) => [plan.planId, plan]));
  const versionById = new Map(versions.map((plan) => [plan.id, plan]));
  const coverageByPlan = childrenByPlan(coverage);
  const missingByPlan = childrenByPlan(missing);
  const policiesByPlan = groupRows(policies, ({ policy }) => policy.planId);
  const stressByPlan = childrenByPlan(stress);
  const superseded = new Set(versions.map((plan) => plan.supersedesPlanId));
  return versions.map((version) => {
    const previous = version.supersedesPlanId && versionById.get(version.supersedesPlanId);
    return EmergencyFundPlanSchema.parse({
      ...planById.get(version.id),
      id: storedId(version),
      status: superseded.has(version.id) ? "superseded" : "active",
      version: version.version,
      createdAt: version.acceptedAt.toISOString(),
      supersedesId: previous ? storedId(previous) : undefined,
      coverageMonths: coverageByPlan.get(version.id)?.map(({ months }) => months) ?? [],
      missingData: missingByPlan.get(version.id)?.map(({ detail }) => detail) ?? [],
      accountPolicies:
        policiesByPlan.get(version.id)?.map(({ policy, accountId }) => ({
          ...policy,
          accountId,
          protectionLimit: policy.protectionLimit ?? undefined,
          protectionGroup: policy.protectionGroup ?? undefined,
          protectionSourceUrl: policy.protectionSourceUrl ?? undefined,
          notes: policy.notes ?? undefined,
        })) ?? [],
      stressScenarios: stressByPlan.get(version.id) ?? [],
    });
  });
}

export async function loadHouseholdPlanning(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
): Promise<HouseholdPlanning & { revision: number }> {
  return db.transaction(
    (tx) => readHouseholdPlanning(tx, householdId, actorUserId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function readHouseholdPlanning(
  tx: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
): Promise<HouseholdPlanning & { revision: number }> {
  const revision = await requireHouseholdReadRevision(tx, householdId, actorUserId);
  const [flowVersions, caseVersions, reserveVersions, assumptionVersions, baselineVersions, decisionVersions, mortgageVersions, jobVersions, taxVersions, fxVersions, growthVersions, retirementVersions, householdVersions, savingVersions, fundVersions, propertyVersions] =
    await Promise.all([
      planRows(tx, householdId, "future_cash_flow"),
      planRows(tx, householdId, "planning_case"),
      planRows(tx, householdId, "emergency_fund"),
      planRows(tx, householdId, "forecast_assumption_set"),
      planRows(tx, householdId, "spending_baseline"),
      planRows(tx, householdId, "financial_decision"),
      planRows(tx, householdId, "mortgage_scenario"),
      planRows(tx, householdId, "job_move_scenario"),
      planRows(tx, householdId, "tax_position"),
      planRows(tx, householdId, "fx_decision"),
      planRows(tx, householdId, "growth_draft"),
      planRows(tx, householdId, "retirement_draft"),
      planRows(tx, householdId, "household_scenario"),
      planRows(tx, householdId, "saving_scenario"),
      planRows(tx, householdId, "fund_scenario"),
      planRows(tx, householdId, "property_history"),
    ]);
  const [futureCashFlows, planningCases, emergencyFundPlans, forecastAssumptionSets, spendingBaselines, decisionRecords, mortgageScenarios, jobMoveScenarios, taxPosition, foreignExchangeDecisions, growthDraft, retirementDraft, householdScenarios, savingScenarios, fundScenarios, propertyIndexHistories] =
    await Promise.all([
      readCashFlows(tx, householdId, flowVersions),
      readCases(tx, householdId, caseVersions),
      readReservePlans(tx, householdId, reserveVersions),
      readForecastAssumptionSets(tx, householdId, assumptionVersions),
      readSpendingBaselines(tx, householdId, baselineVersions),
      readDecisionRecords(tx, householdId, decisionVersions),
      readMortgageScenarios(tx, householdId, mortgageVersions),
      readJobMoveScenarios(tx, householdId, jobVersions),
      readTaxPosition(tx, householdId, taxVersions[0]),
      readFxDecisions(tx, householdId, fxVersions),
      readGrowthDraft(tx, householdId, growthVersions[0]),
      readRetirementDraft(tx, householdId, retirementVersions[0]),
      readHouseholdScenarios(tx, householdId, householdVersions),
      readSavingScenarios(tx, householdId, savingVersions),
      readFundScenarios(tx, householdId, fundVersions),
      readPropertyHistories(tx, householdId, propertyVersions),
    ]);
  return {
    futureCashFlows,
    planningCases,
    emergencyFundPlans,
    forecastAssumptionSets,
    spendingBaselines,
    decisionRecords,
    mortgageScenarios,
    jobMoveScenarios,
    taxPosition,
    foreignExchangeDecisions,
    growthDraft,
    retirementDraft,
    savingScenarios: savingScenarios.length ? savingScenarios : undefined,
    fundScenarios: fundScenarios.length ? fundScenarios : undefined,
    householdScenarios: householdScenarios.length ? householdScenarios : undefined,
    propertyIndexHistories,
    revision,
  };
}

function endpoint(stage: FutureCashFlow["stages"][number]) {
  return stage.direction === "payment" ? stage.fromAccountId : stage.toAccountId;
}

function validateCashFlowStages(flow: FutureCashFlow, accounts: Accounts) {
  allById<FutureCashFlow["stages"][number]>(flow.stages, "cash-flow stage");
  allById(
    flow.stages.flatMap((stage) => stage.actuals),
    "actual cash flow",
  );
  const groups = allById(flow.kind === "decision" ? (flow.groups ?? []) : [], "decision group");
  for (const stage of flow.stages) {
    const account = requirePlanningAccount(accounts, endpoint(stage));
    if (account.currency !== flow.currency) {
      throw new FinanceValidationError("A cash flow must use the currency of its account");
    }
    const expected = "expectedAmount" in stage ? stage.expectedAmount : stage.amount;
    const settled = stage.actuals.reduce(
      (sum, actual) =>
        sum +
        (actual.direction === "payment" || actual.direction === "receipt" ? actual.amount : -actual.amount),
      0,
    );
    if (
      (flow.status === "active" || flow.status === "selected") &&
      settled < expected &&
      (account.closedOn != null ||
        account.liquidity === "illiquid" ||
        account.assetType === "mortgage" ||
        account.assetType === "debt")
    ) {
      throw new FinanceValidationError("An outstanding cash flow requires an open, liquid account");
    }
    if ("groupId" in stage && stage.groupId != null && !groups.has(stage.groupId)) {
      throw new FinanceValidationError("A cash-flow stage references an unknown decision group");
    }
  }
}

function validateChecklist(plan: PlanningCase, flows: Map<string, FutureCashFlow>, actualIds: Set<string>, reconciliationIds: Set<string>) {
  try {
    validatePlanningCaseChecklistStructure(plan);
  } catch (error) {
    throw new FinanceValidationError(error instanceof Error ? error.message : "Invalid planning checklist");
  }
  const links = plan.checklistItems.flatMap(({ financialLinks }) => financialLinks);
  for (const { kind, recordId } of links) {
    if (kind === "reconciliation") {
      if (!reconciliationIds.has(recordId)) throw new FinanceValidationError("A checklist reconciliation must reference a saved tracked decision");
      continue;
    }
    if (kind === "payment_action" ? !actualIds.has(recordId) : flows.get(recordId)?.kind !== kind) {
      throw new FinanceValidationError("A checklist item references an unknown cash flow or payment");
    }
  }
}

function validateCashFlowPlanning(planning: CashFlowPlanning, accounts: Accounts, reconciliationIds: Set<string>) {
  const cases = allById(planning.planningCases, "planning case");
  const flows = allById(planning.futureCashFlows, "future cash flow");
  for (const flow of flows.values()) {
    if (flow.planningCaseId != null && !cases.has(flow.planningCaseId)) {
      throw new FinanceValidationError("A cash flow references an unknown planning case");
    }
    if (
      flow.kind === "decision" &&
      [...flow.dependencyIds, ...flow.alternativeToIds].some((id) => !flows.has(id) || id === flow.id)
    ) {
      throw new FinanceValidationError("A decision references itself or an unknown cash flow");
    }
    validateCashFlowStages(flow, accounts);
  }
  const actualIds = new Set(
    planning.futureCashFlows.flatMap((flow) =>
      flow.stages.flatMap((stage) => stage.actuals.map(({ id }) => id)),
    ),
  );
  for (const plan of cases.values()) validateChecklist(plan, flows, actualIds, reconciliationIds);
}

async function writeGroups(tx: FinanceCommandDatabase, key: PlanKey, flow: FutureCashFlow) {
  if (flow.kind !== "decision") return;
  const groups = flow.groups ?? [];
  const refs: (typeof futureCashFlowReference.$inferInsert)[] = [
    ...flow.dependencyIds.map((targetId, ordinal) => ({
      ...key,
      targetId,
      ordinal,
      kind: "dependency" as const,
    })),
    ...flow.alternativeToIds.map((targetId, ordinal) => ({
      ...key,
      targetId,
      ordinal,
      kind: "alternative" as const,
    })),
  ];
  if (refs.length > 0) await tx.insert(futureCashFlowReference).values(refs);
  if (groups.length === 0) return;
  await tx.insert(futureCashFlowGroup).values(
    groups.map(({ id, name, status }, ordinal) => ({
      ...key,
      id,
      name,
      status,
      ordinal,
    })),
  );
  const costs = groups.flatMap((group) =>
    (group.unresolvedCosts ?? []).map((cost, ordinal) => ({
      ...key,
      ...cost,
      groupId: group.id,
      ordinal,
    })),
  );
  await insertPlanningRows(tx, futureCashFlowGroupCost, costs);
}

async function writeActualsAndBreakdowns(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  stages: FutureCashFlow["stages"],
) {
  const actuals = stages.flatMap((stage) =>
    stage.actuals.map((actual, ordinal) => ({
      ...key,
      ...actual,
      stageId: stage.id,
      ordinal,
    })),
  );
  const breakdowns = stages.flatMap(({ id: stageId, amountBreakdown }) =>
    amountBreakdown == null ? [] : [{ ...key, ...amountBreakdown, stageId }],
  );
  await insertPlanningRows(tx, futureCashFlowActual, actuals);
  if (breakdowns.length === 0) return;
  await tx.insert(futureCashFlowBreakdown).values(breakdowns);
  const deductions = breakdowns.flatMap(({ stageId, deductions }) =>
    deductions.map((deduction, ordinal) => ({
      ...key,
      ...deduction,
      stageId,
      ordinal,
    })),
  );
  const lineage = breakdowns.flatMap(({ stageId, calculationLineage }) =>
    calculationLineage.map((detail, ordinal) => ({
      ...key,
      stageId,
      detail,
      ordinal,
    })),
  );
  await insertPlanningRows(tx, futureCashFlowDeduction, deductions);
  await insertPlanningRows(tx, futureCashFlowLineage, lineage);
}

async function writeCashFlow(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  flow: FutureCashFlow,
  accounts: Accounts,
) {
  await tx.insert(futureCashFlowPlan).values({ ...key, ...flow });
  if (flow.kind === "decision" && flow.costSharing) {
    const owners = ownershipRows(flow.costSharing, await forecastInputOwners(tx, key.householdId));
    await tx.insert(futureCashFlowOwner).values(owners.map((owner) => ({ ...key, ...owner })));
  }
  if (flow.labels.length > 0) {
    await tx
      .insert(futureCashFlowLabel)
      .values(flow.labels.map((label, ordinal) => ({ ...key, label, ordinal })));
  }
  await writeGroups(tx, key, flow);
  await tx.insert(futureCashFlowStage).values(
    flow.stages.map((stage, ordinal) => ({
      ...key,
      ...stage,
      accountId: requirePlanningAccount(accounts, endpoint(stage)).id,
      ordinal,
      expectedDate: "dueDate" in stage ? stage.dueDate : stage.expectedDate,
      expectedAmount: "amount" in stage ? stage.amount : stage.expectedAmount,
    })),
  );
  await writeActualsAndBreakdowns(tx, key, flow.stages);
}

async function writePlanningCase(tx: FinanceCommandDatabase, key: PlanKey, plan: PlanningCase) {
  await tx.insert(planningCasePlan).values({ ...key, ...plan });
  if (plan.labels.length > 0) {
    await tx
      .insert(planningCaseLabel)
      .values(plan.labels.map((label, ordinal) => ({ ...key, label, ordinal })));
  }
  if (plan.checklistItems.length === 0) return;
  await tx.insert(planningChecklistItem).values(
    plan.checklistItems.map((item, ordinal) => ({
      ...key,
      ...item,
      ...item.schedule,
      ordinal,
    })),
  );
  const dependencies = plan.checklistItems.flatMap((item) =>
    item.dependencyIds.map((targetId, ordinal) => ({
      ...key,
      targetId,
      itemId: item.id,
      ordinal,
    })),
  );
  const links = plan.checklistItems.flatMap((item) =>
    item.financialLinks.map((link, ordinal) => ({
      ...key,
      ...link,
      itemId: item.id,
      ordinal,
    })),
  );
  const changes = plan.checklistItems.flatMap((item) =>
    item.statusHistory.map((change, ordinal) => ({
      ...key,
      ...change,
      itemId: item.id,
      ordinal,
    })),
  );
  await insertPlanningRows(tx, planningChecklistDependency, dependencies);
  await insertPlanningRows(tx, planningChecklistLink, links);
  await insertPlanningRows(tx, planningChecklistChange, changes);
}

async function writeReservePlan(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  plan: EmergencyFundPlan,
  accounts: Accounts,
) {
  await tx.insert(emergencyFundPlan).values({ ...key, ...plan });
  await tx.insert(emergencyFundCoverage).values(plan.coverageMonths.map((months) => ({ ...key, months })));
  await tx.insert(emergencyFundStressScenario).values(
    plan.stressScenarios.map((scenario, ordinal) => ({
      ...key,
      ...scenario,
      ordinal,
    })),
  );
  if (plan.missingData.length > 0) {
    await tx
      .insert(emergencyFundMissingData)
      .values(plan.missingData.map((detail, ordinal) => ({ ...key, detail, ordinal })));
  }
  if (plan.accountPolicies.length > 0) {
    await tx.insert(emergencyFundAccountPolicy).values(
      plan.accountPolicies.map((policy, ordinal) => ({
        ...key,
        ...policy,
        ordinal,
        accountId: requirePlanningAccount(accounts, policy.accountId).id,
      })),
    );
  }
}

function canonicalCashFlow(flow: FutureCashFlow): FutureCashFlow {
  if (flow.kind === "commitment") return FutureCashFlowSchema.parse(flow);
  return FutureCashFlowSchema.parse({
    ...flow,
    groups: flow.groups?.length
      ? flow.groups.map((group) => ({
          ...group,
          unresolvedCosts: group.unresolvedCosts?.length ? group.unresolvedCosts : undefined,
        }))
      : undefined,
  });
}

function canonicalPlanningCase(plan: PlanningCase): PlanningCase {
  return PlanningCaseSchema.parse({
    ...plan,
    checklistItems: plan.checklistItems.map((item) => ({
      ...item,
      statusHistory: item.statusHistory.map((change) => ({
        ...change,
        changedAt: new Date(change.changedAt).toISOString(),
      })),
    })),
  });
}

async function saveCashFlowPlanning(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: CashFlowPlanning,
  accounts: Accounts,
) {
  const desired = {
    futureCashFlows: input.futureCashFlows.map(canonicalCashFlow),
    planningCases: input.planningCases.map(canonicalPlanningCase),
  };
  const needsReconciliation = desired.planningCases.some(({ checklistItems }) =>
    checklistItems.some(({ financialLinks }) => financialLinks.some(({ kind }) => kind === "reconciliation")),
  );
  const decisions = needsReconciliation
    ? await readDecisionRecords(tx, householdId, await planRows(tx, householdId, "financial_decision"))
    : [];
  const reconciliationIds = new Set(decisions.filter(({ kind }) => kind === "tracked").map(({ id }) => id));
  validateCashFlowPlanning(desired, accounts, reconciliationIds);
  const [flowVersions, caseVersions] = await Promise.all([
    planRows(tx, householdId, "future_cash_flow"),
    planRows(tx, householdId, "planning_case"),
  ]);
  const [currentFlows, currentCases] = await Promise.all([
    readCashFlows(tx, householdId, flowVersions),
    readCases(tx, householdId, caseVersions),
  ]);
  await saveChangedPlans(
    tx,
    householdId,
    actorUserId,
    "planning_case",
    caseVersions,
    currentCases,
    desired.planningCases,
    (key, plan) => writePlanningCase(tx, key, plan),
  );
  await saveChangedPlans(
    tx,
    householdId,
    actorUserId,
    "future_cash_flow",
    flowVersions,
    currentFlows,
    desired.futureCashFlows,
    (key, flow) => writeCashFlow(tx, key, flow, accounts),
  );
}

async function appendReserveVersions(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: EmergencyFundPlan[],
  accounts: Accounts,
) {
  const versions = await planRows(tx, householdId, "emergency_fund");
  const current = await readReservePlans(tx, householdId, versions);
  const existingIds = new Set(current.map(({ id }) => id));
  const liveBySeries = new Map(
    current.filter(({ status }) => status === "active").map((plan) => [plan.seriesId, plan]),
  );
  const versionsById = new Map(versions.map((version) => [storedId(version), version]));
  const desired = [
    ...allById(
      input.map((plan) => EmergencyFundPlanSchema.parse(plan)),
      "reserve plan",
    ).values(),
  ].toSorted((a, b) => a.version - b.version);
  const superseded = new Set(desired.map(({ supersedesId }) => supersedesId));
  for (const plan of desired) {
    if (existingIds.has(plan.id))
      throw new FinanceValidationError("Previously saved reserve plans cannot be edited");
    if ((plan.status === "superseded") !== superseded.has(plan.id)) {
      throw new FinanceValidationError("A superseded reserve version requires its successor");
    }
    const previous = liveBySeries.get(plan.seriesId);
    if (
      previous == null
        ? plan.supersedesId != null
        : plan.supersedesId !== previous.id ||
          plan.version !== previous.version + 1 ||
          Date.parse(plan.createdAt) < Date.parse(previous.createdAt)
    ) {
      throw new FinanceValidationError("Reserve versions must extend the active version of their series");
    }
    const version = await appendPlan(
      tx,
      householdId,
      actorUserId,
      "emergency_fund",
      plan.id,
      previous && versionsById.get(previous.id),
      { acceptedAt: new Date(plan.createdAt), version: plan.version },
    );
    await writeReservePlan(tx, { householdId, planId: version.id }, plan, accounts);
    liveBySeries.set(plan.seriesId, plan);
    versionsById.set(plan.id, version);
  }
}

async function savePlanningWithPeople(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  { forecastAssumptionSets, spendingBaseline, jobMoveScenarios, taxPosition }: SaveHouseholdPlanningCommand,
  accounts: Awaited<ReturnType<typeof planningAccounts>>,
) {
  if (forecastAssumptionSets || spendingBaseline || jobMoveScenarios || taxPosition) {
    const people = await forecastInputOwners(tx, householdId);
    if (forecastAssumptionSets) {
      await saveForecastAssumptionSets(
        tx,
        householdId,
        actorUserId,
        forecastAssumptionSets,
        accounts,
        people,
      );
    }
    if (spendingBaseline)
      await appendSpendingBaseline(tx, householdId, actorUserId, spendingBaseline, people);
    if (jobMoveScenarios) await saveJobMoveScenarios(tx, householdId, actorUserId, jobMoveScenarios, accounts, people);
    if (taxPosition) await saveTaxPosition(tx, householdId, actorUserId, taxPosition, accounts, people);
  }
}

async function saveOtherHouseholdPlans(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  { propertyIndexHistories, growthDraft, retirementDraft, foreignExchangeDecisions }: SaveHouseholdPlanningCommand,
  accounts: Awaited<ReturnType<typeof planningAccounts>>,
) {
  if (propertyIndexHistories) await savePropertyHistories(tx, householdId, actorUserId, propertyIndexHistories, accounts);
  if (growthDraft) await saveGrowthDraft(tx, householdId, actorUserId, growthDraft, accounts);
  if (retirementDraft) await saveRetirementDraft(tx, householdId, actorUserId, retirementDraft, accounts);
  if (foreignExchangeDecisions) await saveFxDecisions(tx, householdId, actorUserId, foreignExchangeDecisions);
}

export async function saveHouseholdPlanning(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: SaveHouseholdPlanningCommand,
) {
  const { cashFlowPlanning, decisionLedger, forecastAssumptionSets, reserveVersions, spendingBaseline,
    foreignExchangeDecisions, jobMoveScenarios, taxPosition, growthDraft, retirementDraft, propertyIndexHistories } = command;
  if (!(cashFlowPlanning || decisionLedger || reserveVersions?.length || forecastAssumptionSets || spendingBaseline ||
    foreignExchangeDecisions || jobMoveScenarios || taxPosition || growthDraft || retirementDraft || command.householdScenarios || command.savingScenarios || command.fundScenarios || propertyIndexHistories))
    throw new FinanceValidationError("There is no planning data to save");
  return runHouseholdResourceCommand(db, householdId, actorUserId, command, async (tx) => {
    const accounts = await planningAccounts(tx, householdId);
    if (decisionLedger) await saveDecisionLedger(tx, householdId, actorUserId, decisionLedger, accounts);
    if (cashFlowPlanning)
      await saveCashFlowPlanning(tx, householdId, actorUserId, cashFlowPlanning, accounts);
    if (reserveVersions) await appendReserveVersions(tx, householdId, actorUserId, reserveVersions, accounts);
    await saveOtherHouseholdPlans(tx, householdId, actorUserId, command, accounts);
    await savePlanningWithPeople(tx, householdId, actorUserId, command, accounts);
    if (command.savingScenarios) await saveSavingScenarios(tx,householdId,actorUserId,command.savingScenarios,await forecastInputOwners(tx,householdId));
    if (command.fundScenarios) await saveFundScenarios(tx,householdId,actorUserId,command.fundScenarios,accounts,await forecastInputOwners(tx,householdId));
    if (command.householdScenarios) await saveHouseholdScenarios(tx,householdId,actorUserId,command.householdScenarios,accounts,await forecastInputOwners(tx,householdId));
    if (cashFlowPlanning && !jobMoveScenarios) {
      const versions = await planRows(tx, householdId, "job_move_scenario");
      const scenarios = await readJobMoveScenarios(tx, householdId, versions);
      await validateScenarioFlowReferences(tx, householdId, scenarios);
    }
  });
}
