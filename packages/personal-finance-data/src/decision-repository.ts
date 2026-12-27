import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  FinancialDecisionRecordSchema,
  type FinancialDecisionRecord,
  type TrackedFinancialDecisionRecord,
  type AdoptedDecisionForecastRecord,
} from "personal-finance-contracts/decision-records";
import { MortgageScenarioSchema, type MortgageScenario } from "personal-finance-contracts/mortgage-scenarios";
import {
  adoptedAction,
  adoptedAssumptionId,
  adoptedAssumptionSet,
  adoptedBalanceCheckpoint,
  adoptedBalanceCheckpointAccount,
  adoptedRate,
  adoptedReference,
  adoptedReview,
  adoptedSourceBalance,
  decisionAssumptionChange,
  decisionCheckpoint,
  decisionDivergence,
  decisionInterpretation,
  decisionLineage,
  decisionObservation,
  financialDecisionPlan,
  mortgageScenarioPlan,
  mortgageScenarioRateChange,
} from "./decision-schema";
import { FinanceValidationError, type FinanceCommandDatabase } from "./finance-repository";
import {
  allById,
  childrenByPlan,
  equalRecords,
  groupRows,
  insertPlanningRows,
  planRows,
  planScope,
  requirePlanningAccount,
  saveChangedPlans,
  storedId,
  type Accounts,
  type PlanKey,
  type PlanRow,
  type ReadDatabase,
} from "./planning-versions";
import { financialAccount } from "./project-schema";

export type DecisionLedger = {
  decisionRecords: FinancialDecisionRecord[];
  mortgageScenarios: MortgageScenario[];
};

type DecisionPlan = typeof financialDecisionPlan.$inferSelect;
const activePlans = (versions: PlanRow[]) => versions.filter(({ isDeleted }) => !isDeleted);

function childKey(planId: string, ordinal: number) {
  return `${planId}:${ordinal}`;
}

function byParent<T extends { planId: string; parentOrdinal: number }>(rows: T[]) {
  return groupRows(rows, ({ planId, parentOrdinal }) => childKey(planId, parentOrdinal));
}

function keyFor<T extends { planId: string; ordinal: number }>({ planId, ordinal }: T) {
  return childKey(planId, ordinal);
}

async function readTracked(
  db: ReadDatabase,
  householdId: string,
  plans: DecisionPlan[],
  keys: Map<string, PlanRow>,
) {
  if (plans.length === 0) return [];
  const ids = plans.map(({ planId }) => planId);
  const [lineage, checkpoints, observations, divergence, interpretations, changes] = await Promise.all([
    db
      .select()
      .from(decisionLineage)
      .where(planScope(decisionLineage, householdId, ids))
      .orderBy(decisionLineage.ordinal),
    db
      .select()
      .from(decisionCheckpoint)
      .where(planScope(decisionCheckpoint, householdId, ids))
      .orderBy(decisionCheckpoint.ordinal),
    db
      .select()
      .from(decisionObservation)
      .where(planScope(decisionObservation, householdId, ids))
      .orderBy(decisionObservation.ordinal),
    db
      .select()
      .from(decisionDivergence)
      .where(planScope(decisionDivergence, householdId, ids))
      .orderBy(decisionDivergence.ordinal),
    db
      .select()
      .from(decisionInterpretation)
      .where(planScope(decisionInterpretation, householdId, ids))
      .orderBy(decisionInterpretation.ordinal),
    db
      .select()
      .from(decisionAssumptionChange)
      .where(planScope(decisionAssumptionChange, householdId, ids))
      .orderBy(decisionAssumptionChange.ordinal),
  ]);
  const lineages = childrenByPlan(lineage);
  const expected = childrenByPlan(checkpoints);
  const observed = childrenByPlan(observations);
  const statements = childrenByPlan(interpretations);
  const causes = byParent(divergence);
  const revisions = byParent(changes);
  return plans.map((plan) =>
    FinancialDecisionRecordSchema.parse({
      ...plan,
      id: storedId(keys.get(plan.planId)),
      selectedScenario: { id: plan.selectedScenarioId, label: plan.selectedScenarioLabel },
      forecast: {
        capturedAt: plan.capturedAt?.toISOString(),
        calculationVersion: plan.calculationVersion,
        checkpoints: expected.get(plan.planId) ?? [],
        lineage: (lineages.get(plan.planId) ?? []).map((row) => ({
          ...row,
          version: row.version ?? undefined,
        })),
      },
      observations: (observed.get(plan.planId) ?? []).map((row) => ({
        ...row,
        observedAt: row.observedAt.toISOString(),
        divergenceSources: causes.get(keyFor(row)) ?? [],
      })),
      interpretations: (statements.get(plan.planId) ?? []).map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        assumptionChanges: revisions.get(keyFor(row)) ?? [],
      })),
    }),
  );
}

async function adoptedChildren(db: ReadDatabase, householdId: string, ids: string[]) {
  const [references, balances, sets, assumptions, rates, actions, checkpoints, checkpointAccounts, reviews] =
    await Promise.all([
      db
        .select()
        .from(adoptedReference)
        .where(planScope(adoptedReference, householdId, ids))
        .orderBy(adoptedReference.ordinal),
      db
        .select()
        .from(adoptedSourceBalance)
        .where(planScope(adoptedSourceBalance, householdId, ids))
        .orderBy(adoptedSourceBalance.ordinal),
      db
        .select()
        .from(adoptedAssumptionSet)
        .where(planScope(adoptedAssumptionSet, householdId, ids))
        .orderBy(adoptedAssumptionSet.ordinal),
      db
        .select()
        .from(adoptedAssumptionId)
        .where(planScope(adoptedAssumptionId, householdId, ids))
        .orderBy(adoptedAssumptionId.ordinal),
      db
        .select()
        .from(adoptedRate)
        .where(planScope(adoptedRate, householdId, ids))
        .orderBy(adoptedRate.ordinal),
      db
        .select()
        .from(adoptedAction)
        .where(planScope(adoptedAction, householdId, ids))
        .orderBy(adoptedAction.ordinal),
      db
        .select()
        .from(adoptedBalanceCheckpoint)
        .where(planScope(adoptedBalanceCheckpoint, householdId, ids))
        .orderBy(adoptedBalanceCheckpoint.ordinal),
      db
        .select()
        .from(adoptedBalanceCheckpointAccount)
        .where(planScope(adoptedBalanceCheckpointAccount, householdId, ids))
        .orderBy(adoptedBalanceCheckpointAccount.ordinal),
      db
        .select()
        .from(adoptedReview)
        .where(planScope(adoptedReview, householdId, ids))
        .orderBy(adoptedReview.ordinal),
    ]);
  return {
    references: childrenByPlan(references),
    balances: childrenByPlan(balances),
    sets: childrenByPlan(sets),
    assumptions: byParent(assumptions),
    rates: childrenByPlan(rates),
    actions: childrenByPlan(actions),
    checkpoints: childrenByPlan(checkpoints),
    checkpointAccounts: byParent(checkpointAccounts),
    reviews: childrenByPlan(reviews),
  };
}

async function readAdopted(
  db: ReadDatabase,
  householdId: string,
  plans: DecisionPlan[],
  keys: Map<string, PlanRow>,
) {
  if (plans.length === 0) return [];
  const children = await adoptedChildren(
    db,
    householdId,
    plans.map(({ planId }) => planId),
  );
  return plans.map((plan) => {
    const { planId } = plan;
    const references = children.references.get(planId) ?? [];
    const related = (kind: typeof adoptedReference.$inferSelect.kind) =>
      references
        .filter((row) => row.kind === kind)
        .map(({ id, name, planningCaseId }) => ({ id, name, planningCaseId: planningCaseId ?? undefined }));
    return FinancialDecisionRecordSchema.parse({
      ...plan,
      id: storedId(keys.get(planId)),
      adoptedAt: plan.adoptedAt?.toISOString(),
      ...(plan.fiThrough == null ? {} : {
        fiProjection: { through: plan.fiThrough, target: plan.fiTarget, expectedDate: plan.fiExpectedDate },
      }),
      selectedDecisions: related("selected"),
      undecidedDecisions: related("undecided"),
      planningCases: related("case"),
      commitments: related("commitment"),
      sourceBalances: children.balances.get(planId) ?? [],
      rates: children.rates.get(planId) ?? [],
      actions: children.actions.get(planId) ?? [],
      reservePreference: {
        emergencyFundPlanId: plan.emergencyFundPlanId ?? undefined,
        coverageMonths: plan.coverageMonths,
      },
      assumptionSets: (children.sets.get(planId) ?? []).map((row) => {
        const ids = children.assumptions.get(keyFor(row)) ?? [];
        return {
          ...row,
          incomeAssumptionIds: ids
            .filter(({ kind }) => kind === "income")
            .map(({ assumptionId }) => assumptionId),
          expenditureAssumptionIds: ids
            .filter(({ kind }) => kind === "expenditure")
            .map(({ assumptionId }) => assumptionId),
        };
      }),
      balanceCheckpoints: (children.checkpoints.get(planId) ?? []).map((row) => ({
        ...row,
        accounts: children.checkpointAccounts.get(keyFor(row)) ?? [],
      })),
      reviews: (children.reviews.get(planId) ?? []).map((row) => ({
        ...row,
        requestedAt: row.requestedAt.toISOString(),
      })),
    });
  });
}

export async function readDecisionRecords(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const active = activePlans(versions);
  if (active.length === 0) return [];
  const keys = new Map(active.map((row) => [row.id, row]));
  const plans = await db
    .select()
    .from(financialDecisionPlan)
    .where(
      planScope(
        financialDecisionPlan,
        householdId,
        active.map(({ id }) => id),
      ),
    );
  const [tracked, adopted] = await Promise.all([
    readTracked(
      db,
      householdId,
      plans.filter(({ kind }) => kind === "tracked"),
      keys,
    ),
    readAdopted(
      db,
      householdId,
      plans.filter(({ kind }) => kind === "adopted-forecast"),
      keys,
    ),
  ]);
  const mortgage = plans
    .filter(({ kind }) => kind === "mortgage")
    .map((plan) =>
      FinancialDecisionRecordSchema.parse({
        ...plan,
        id: storedId(keys.get(plan.planId)),
        status: "recorded",
      }),
    );
  const byId = new Map([...tracked, ...adopted, ...mortgage].map((record) => [record.id, record]));
  return active.map((version) => {
    const record = byId.get(storedId(version));
    if (!record) throw new Error("Missing saved decision details");
    return record;
  });
}

export async function readMortgageScenarios(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const active = activePlans(versions);
  if (active.length === 0) return [];
  const activeIds = active.map(({ id }) => id);
  const mortgageAccount = alias(financialAccount, "scenario_mortgage");
  const propertyAccount = alias(financialAccount, "scenario_property");
  const [rows, rateRows] = await Promise.all([db
    .select({
      plan: mortgageScenarioPlan,
      mortgageAccountId: mortgageAccount.externalKey,
      propertyAccountId: propertyAccount.externalKey,
    })
    .from(mortgageScenarioPlan)
    .leftJoin(
      mortgageAccount,
      and(
        eq(mortgageAccount.householdId, mortgageScenarioPlan.householdId),
        eq(mortgageAccount.id, mortgageScenarioPlan.mortgageAccountId),
      ),
    )
    .leftJoin(
      propertyAccount,
      and(
        eq(propertyAccount.householdId, mortgageScenarioPlan.householdId),
        eq(propertyAccount.id, mortgageScenarioPlan.propertyAccountId),
      ),
    )
    .where(
      planScope(
        mortgageScenarioPlan,
        householdId,
        activeIds,
      ),
    ), db.select().from(mortgageScenarioRateChange)
      .where(planScope(mortgageScenarioRateChange, householdId, activeIds))
      .orderBy(mortgageScenarioRateChange.ordinal)]);
  const rowByPlan = new Map(rows.map((row) => [row.plan.planId, row]));
  const ratesByPlan = childrenByPlan(rateRows);
  return active.map((version) => {
    const row = rowByPlan.get(version.id);
    if (!row) throw new Error("Missing saved mortgage scenario details");
    return MortgageScenarioSchema.parse({
      ...row.plan,
      id: storedId(version),
      decisionRecordId: row.plan.decisionRecordId ?? undefined,
      source: {
        mortgageAccountId: row.mortgageAccountId ?? undefined,
        propertyAccountId: row.propertyAccountId ?? undefined,
        snapshotDate: row.plan.snapshotDate ?? undefined,
      },
      assumptions: {
        ...row.plan,
        accrualStartDate: row.plan.accrualStartDate ?? undefined,
        fixedPeriodEnd: row.plan.fixedPeriodEnd ?? undefined,
        additionalRateChanges: ratesByPlan.get(version.id)?.map(({ date, rate }) => ({ date, rate })),
      },
    });
  });
}

function asTimestamp(value: string) {
  return new Date(value).toISOString();
}

function canonicalDecision(record: FinancialDecisionRecord) {
  if (record.kind === "mortgage") return record;
  if (record.kind === "adopted-forecast")
    return {
      ...record,
      adoptedAt: asTimestamp(record.adoptedAt),
      reviews: record.reviews.map((review) => ({ ...review, requestedAt: asTimestamp(review.requestedAt) })),
    };
  return {
    ...record,
    forecast: { ...record.forecast, capturedAt: asTimestamp(record.forecast.capturedAt) },
    observations: record.observations.map((row) => ({ ...row, observedAt: asTimestamp(row.observedAt) })),
    interpretations: record.interpretations.map((row) => ({ ...row, createdAt: asTimestamp(row.createdAt) })),
  };
}

function validatesNewDecision(record: FinancialDecisionRecord, scenarios: Map<string, MortgageScenario>) {
  if (record.kind === "mortgage" && scenarios.get(record.scenarioId)?.decisionRecordId !== record.id) {
    throw new FinanceValidationError("A mortgage decision must link to its saved mortgage scenario");
  }
  if (record.kind === "tracked") {
    const checkpoints = allById(record.forecast.checkpoints, "decision checkpoint");
    allById(record.observations, "decision observation");
    allById(record.interpretations, "decision interpretation");
    const observed = new Set(record.observations.map(({ checkpointId }) => checkpointId));
    if (observed.size !== record.observations.length || [...observed].some((id) => !checkpoints.has(id))) {
      throw new FinanceValidationError("Each decision checkpoint can have one observation");
    }
  }
  if (record.kind === "adopted-forecast") {
    const selected = new Set(record.selectedDecisions.map(({ id }) => id));
    allById(record.reviews, "decision review");
    if (record.reviews.some(({ decisionId }) => !selected.has(decisionId))) {
      throw new FinanceValidationError("A review must reference a decision selected in the saved forecast");
    }
  }
}

function isPrefix(before: unknown[], after: unknown[]) {
  return equalRecords(before, after.slice(0, before.length));
}

function preservesHistory(before: FinancialDecisionRecord, after?: FinancialDecisionRecord): boolean {
  if (before.kind === "tracked" && after?.kind === "tracked") {
    return (
      equalRecords(before, {
        ...after,
        observations: before.observations,
        interpretations: before.interpretations,
      }) &&
      isPrefix(before.observations, after.observations) &&
      isPrefix(before.interpretations, after.interpretations)
    );
  }
  if (before.kind === "adopted-forecast" && after?.kind === "adopted-forecast") {
    return (
      equalRecords(before, { ...after, reviews: before.reviews }) && isPrefix(before.reviews, after.reviews)
    );
  }
  return equalRecords(before, after);
}

async function writeTracked(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  record: TrackedFinancialDecisionRecord,
) {
  const { forecast, selectedScenario } = record;
  await tx.insert(financialDecisionPlan).values({
    ...key,
    ...record,
    capturedAt: new Date(forecast.capturedAt),
    calculationVersion: forecast.calculationVersion,
    selectedScenarioId: selectedScenario.id,
    selectedScenarioLabel: selectedScenario.label,
  });
  await insertPlanningRows(
    tx,
    decisionLineage,
    forecast.lineage.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    decisionCheckpoint,
    forecast.checkpoints.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    decisionObservation,
    record.observations.map((row, ordinal) => ({
      ...key,
      ...row,
      ordinal,
      observedAt: new Date(row.observedAt),
    })),
  );
  await insertPlanningRows(
    tx,
    decisionDivergence,
    record.observations.flatMap((row, parentOrdinal) =>
      row.divergenceSources.map((cause, ordinal) => ({ ...key, ...cause, ordinal, parentOrdinal })),
    ),
  );
  await insertPlanningRows(
    tx,
    decisionInterpretation,
    record.interpretations.map((row, ordinal) => ({
      ...key,
      ...row,
      ordinal,
      createdAt: new Date(row.createdAt),
    })),
  );
  await insertPlanningRows(
    tx,
    decisionAssumptionChange,
    record.interpretations.flatMap((row, parentOrdinal) =>
      row.assumptionChanges.map((change, ordinal) => ({ ...key, ...change, ordinal, parentOrdinal })),
    ),
  );
}

async function writeAdoptedReferences(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  record: AdoptedDecisionForecastRecord,
) {
  const references = [
    ...record.selectedDecisions.map((row) => ({ ...row, kind: "selected" as const })),
    ...record.undecidedDecisions.map((row) => ({ ...row, kind: "undecided" as const })),
    ...record.planningCases.map((row) => ({ ...row, kind: "case" as const })),
    ...record.commitments.map((row) => ({ ...row, kind: "commitment" as const })),
  ];
  await insertPlanningRows(
    tx,
    adoptedReference,
    references.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    adoptedAssumptionSet,
    record.assumptionSets.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    adoptedAssumptionId,
    record.assumptionSets.flatMap((row, parentOrdinal) =>
      [
        ...row.incomeAssumptionIds.map((assumptionId) => ({ assumptionId, kind: "income" as const })),
        ...row.expenditureAssumptionIds.map((assumptionId) => ({
          assumptionId,
          kind: "expenditure" as const,
        })),
      ].map((assumption, ordinal) => ({ ...key, ...assumption, ordinal, parentOrdinal })),
    ),
  );
}

async function writeAdopted(tx: FinanceCommandDatabase, key: PlanKey, record: AdoptedDecisionForecastRecord) {
  await tx.insert(financialDecisionPlan).values({
    ...key,
    ...record,
    ...record.reservePreference,
    adoptedAt: new Date(record.adoptedAt),
    fiThrough: record.fiProjection?.through,
    fiTarget: record.fiProjection?.target,
    fiExpectedDate: record.fiProjection?.expectedDate,
  });
  await writeAdoptedReferences(tx, key, record);
  await insertPlanningRows(
    tx,
    adoptedSourceBalance,
    record.sourceBalances.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    adoptedRate,
    record.rates.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    adoptedAction,
    record.actions.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    adoptedBalanceCheckpoint,
    record.balanceCheckpoints.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    adoptedBalanceCheckpointAccount,
    record.balanceCheckpoints.flatMap((row, parentOrdinal) =>
      row.accounts.map((account, ordinal) => ({ ...key, ...account, ordinal, parentOrdinal })),
    ),
  );
  await insertPlanningRows(
    tx,
    adoptedReview,
    record.reviews.map((row, ordinal) => ({
      ...key,
      ...row,
      ordinal,
      requestedAt: new Date(row.requestedAt),
    })),
  );
}

async function writeDecision(tx: FinanceCommandDatabase, key: PlanKey, record: FinancialDecisionRecord) {
  if (record.kind === "tracked") return writeTracked(tx, key, record);
  if (record.kind === "adopted-forecast") return writeAdopted(tx, key, record);
  await tx.insert(financialDecisionPlan).values({ ...key, ...record });
}

async function writeMortgageScenario(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  record: MortgageScenario,
  accounts: Accounts,
) {
  const { source, assumptions: { additionalRateChanges, ...assumptions } } = record;
  await tx.insert(mortgageScenarioPlan).values({
    ...key,
    ...record,
    ...assumptions,
    snapshotDate: source.snapshotDate,
    mortgageAccountId:
      source.mortgageAccountId == null
        ? undefined
        : requirePlanningAccount(accounts, source.mortgageAccountId).id,
    propertyAccountId:
      source.propertyAccountId == null
        ? undefined
        : requirePlanningAccount(accounts, source.propertyAccountId).id,
  });
  await insertPlanningRows(tx, mortgageScenarioRateChange, (additionalRateChanges ?? []).map((row, ordinal) => ({ ...key, ...row, ordinal })));
}

function validateLedger(
  ledger: DecisionLedger,
  savedDecisions: FinancialDecisionRecord[],
  savedScenarios: MortgageScenario[],
) {
  const scenarios = allById(ledger.mortgageScenarios, "mortgage scenario");
  const decisions = allById(ledger.decisionRecords, "decision record");
  for (const before of savedDecisions) {
    if (!preservesHistory(before, decisions.get(before.id))) {
      throw new FinanceValidationError(
        "Saved decisions can only add observations, interpretations, or reviews",
      );
    }
  }
  for (const before of savedScenarios) {
    if (!equalRecords(before, scenarios.get(before.id))) {
      throw new FinanceValidationError("Saved mortgage scenarios are read-only");
    }
  }
  for (const scenario of scenarios.values()) {
    if (scenario.decisionRecordId == null) continue;
    const linked = decisions.get(scenario.decisionRecordId);
    if (linked?.kind !== "mortgage" || linked.scenarioId !== scenario.id) {
      throw new FinanceValidationError("A mortgage scenario must link back to its saved decision");
    }
  }
  for (const record of decisions.values()) validatesNewDecision(record, scenarios);
}

export async function saveDecisionLedger(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: DecisionLedger,
  accounts: Accounts,
) {
  const ledger = {
    decisionRecords: input.decisionRecords.map((record) =>
      canonicalDecision(FinancialDecisionRecordSchema.parse(record)),
    ),
    mortgageScenarios: input.mortgageScenarios.map((scenario) => {
      const parsed = MortgageScenarioSchema.parse(scenario);
      if (!parsed.assumptions.additionalRateChanges?.length) delete parsed.assumptions.additionalRateChanges;
      return parsed;
    }),
  };
  const [decisionVersions, mortgageVersions] = await Promise.all([
    planRows(tx, householdId, "financial_decision"),
    planRows(tx, householdId, "mortgage_scenario"),
  ]);
  const [savedDecisions, savedScenarios] = await Promise.all([
    readDecisionRecords(tx, householdId, decisionVersions),
    readMortgageScenarios(tx, householdId, mortgageVersions),
  ]);
  validateLedger(ledger, savedDecisions, savedScenarios);
  await saveChangedPlans(
    { tx, householdId, actorUserId },
    "financial_decision",
    decisionVersions,
    savedDecisions,
    ledger.decisionRecords,
    (key, record) => writeDecision(tx, key, record),
  );
  await saveChangedPlans(
    { tx, householdId, actorUserId },
    "mortgage_scenario",
    mortgageVersions,
    savedScenarios,
    ledger.mortgageScenarios,
    (key, scenario) => writeMortgageScenario(tx, key, scenario, accounts),
  );
}
