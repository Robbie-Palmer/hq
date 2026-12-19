import { eq } from "drizzle-orm";
import { Decimal } from "finance-money";
import {
  type ForeignExchangeDecisionRecord,
  ForeignExchangeDecisionRecordSchema,
} from "personal-finance-contracts/foreign-exchange";
import {
  type JobMoveScenario,
  JobMoveScenarioSchema,
} from "personal-finance-contracts/job-move-scenarios";
import {
  type FundScenario,
  FundScenarioSchema,
  fundLinkIssue,
  type HouseholdScenario,
  HouseholdScenarioSchema,
  type SavingScenario,
  SavingScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import {
  type TaxPositionData,
  TaxPositionDataSchema,
} from "personal-finance-contracts/tax-position";
import {
  type FinanceCommandDatabase,
  FinanceValidationError,
  readAccountOwnership,
} from "./finance-repository";
import type { forecastInputOwners } from "./forecast-repository";
import {
  type Accounts,
  allById,
  appendPlan,
  childrenByPlan,
  equalRecords,
  insertPlanningRows,
  type PlanKey,
  type PlanRow,
  planRows,
  planScope,
  type ReadDatabase,
  readMix,
  requirePlanningAccount,
  riskColumns,
  saveChangedPlans,
  storedId,
} from "./planning-versions";
import { financialAccount, financialEntity } from "./project-schema";
import {
  brokerEntryRow,
  fundScenarioPlan,
  fxDecisionPlan,
  fxDecisionRate,
  fxDecisionReconciliation,
  householdScenarioEvent,
  householdScenarioMember,
  householdScenarioPlan,
  jobMoveConsultancyComparison,
  jobMoveCurrentRole,
  jobMoveFlowLink,
  jobMovePensionPolicy,
  jobMovePensionTier,
  jobMoveScenarioPlan,
  savingScenarioPlan,
  savingScenarioTier,
  scenarioAllocation,
  scenarioLandlord,
  scenarioPropertyChange,
  scenarioProtection,
  scenarioQuote,
  scenarioRental,
  scenarioSaving,
  taxContributionPlan,
  taxDisposalPlan,
  taxIncomePlan,
  taxPositionPlan,
  taxProfilePlan,
  taxUnsupportedCase,
} from "./scenario-schema";

type People = Awaited<ReturnType<typeof forecastInputOwners>>;
type References = { accounts: Map<string, string>; members: Map<string, string | null> };

export async function householdReferenceKeys(db: ReadDatabase, householdId: string): Promise<References> {
  const [accounts, people] = await Promise.all([
    db
      .select({ id: financialAccount.id, externalKey: financialAccount.externalKey })
      .from(financialAccount)
      .where(eq(financialAccount.householdId, householdId)),
    db
      .select({ id: financialEntity.id, externalKey: financialEntity.externalKey })
      .from(financialEntity)
      .where(eq(financialEntity.householdId, householdId)),
  ]);
  return {
    accounts: new Map(accounts.map(({ id, externalKey }) => [id, externalKey])),
    members: new Map(people.map(({ id, externalKey }) => [id, externalKey])),
  };
}

function nullableValues<T extends object>(row: T): T {
  // Database NULL maps to an omitted field in these DTOs.
  return Object.fromEntries(Object.entries(row).map(([field, value]) => [field, value ?? undefined])) as T;
}

function currentPlans(versions: PlanRow[]) {
  return versions.filter(({ isDeleted }) => !isDeleted);
}

function accountKey(accounts: Accounts, id: string | undefined) {
  return id == null ? undefined : requirePlanningAccount(accounts, id).id;
}

function memberKey(people: People, id: string) {
  const key = people.get(id);
  if (!key) throw new FinanceValidationError("A planning record references an unknown household member");
  return key;
}

function externalKey(references: Map<string, string | null>, id: string | null) {
  if (id == null) return undefined;
  const key = references.get(id);
  if (!key) throw new Error("A stored planning reference is missing an external ID");
  return key;
}

function planningRow<T extends { planId: string }>(rows: T[]) {
  return new Map(rows.map((row) => [row.planId, row]));
}

export async function readJobMoveScenarios(
  db: ReadDatabase,
  householdId: string,
  versions: PlanRow[],
  refs?: References,
) {
  const active = currentPlans(versions);
  if (active.length === 0) return [];
  const ids = active.map(({ id }) => id);
  const [scenarios, roles, consultancies, policies, tiers, links, references] = await Promise.all([
    db
      .select()
      .from(jobMoveScenarioPlan)
      .where(planScope(jobMoveScenarioPlan, householdId, ids)),
    db
      .select()
      .from(jobMoveCurrentRole)
      .where(planScope(jobMoveCurrentRole, householdId, ids)),
    db
      .select()
      .from(jobMoveConsultancyComparison)
      .where(planScope(jobMoveConsultancyComparison, householdId, ids)),
    db
      .select()
      .from(jobMovePensionPolicy)
      .where(planScope(jobMovePensionPolicy, householdId, ids)),
    db
      .select()
      .from(jobMovePensionTier)
      .where(planScope(jobMovePensionTier, householdId, ids))
      .orderBy(jobMovePensionTier.ordinal),
    db
      .select()
      .from(jobMoveFlowLink)
      .where(planScope(jobMoveFlowLink, householdId, ids))
      .orderBy(jobMoveFlowLink.ordinal),
    refs ?? householdReferenceKeys(db, householdId),
  ]);
  const scenarioByPlan = planningRow(scenarios);
  const roleByPlan = planningRow(roles);
  const consultancyByPlan = planningRow(consultancies);
  const policyByPlan = planningRow(policies);
  const tiersByPlan = childrenByPlan(tiers);
  const linksByPlan = childrenByPlan(links);
  return active.map((version) => {
    const row = scenarioByPlan.get(version.id);
    if (!row) throw new Error("Missing saved job move");
    const role = roleByPlan.get(version.id);
    const consultancy = consultancyByPlan.get(version.id);
    const policy = policyByPlan.get(version.id);
    const flowLinks = linksByPlan.get(version.id) ?? [];
    const future = flowLinks.filter(({ kind }) => kind === "future").map(({ flowId }) => flowId);
    return JobMoveScenarioSchema.parse({
      ...nullableValues(row),
      id: storedId(version),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      householdMemberId: externalKey(references.members, row.householdMemberId),
      destinationAccountId: externalKey(references.accounts, row.destinationAccountId),
      pensionAccountId: externalKey(references.accounts, row.pensionAccountId),
      currentRole: role && nullableValues(role),
      consultancyComparison: consultancy && nullableValues(consultancy),
      employerPensionPolicy: policy && {
        ...nullableValues(policy),
        tiers: tiersByPlan.get(version.id) ?? [],
      },
      replacedRecurringFlowIds: flowLinks
        .filter(({ kind }) => kind === "recurring")
        .map(({ flowId }) => flowId),
      includedFutureCashFlowIds: future.length ? future : undefined,
    });
  });
}

async function writeJobMove(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  scenario: JobMoveScenario,
  accounts: Accounts,
  people: People,
) {
  await tx.insert(jobMoveScenarioPlan).values({
    ...key,
    ...scenario,
    createdAt: new Date(scenario.createdAt),
    updatedAt: new Date(scenario.updatedAt),
    householdMemberId:
      scenario.householdMemberId == null ? undefined : memberKey(people, scenario.householdMemberId),
    destinationAccountId: accountKey(accounts, scenario.destinationAccountId),
    pensionAccountId: accountKey(accounts, scenario.pensionAccountId),
  });
  if (scenario.currentRole) await tx.insert(jobMoveCurrentRole).values({ ...key, ...scenario.currentRole });
  if (scenario.consultancyComparison) {
    await tx.insert(jobMoveConsultancyComparison).values({ ...key, ...scenario.consultancyComparison });
  }
  const refs = [
    ...scenario.replacedRecurringFlowIds.map((flowId) => ({ kind: "recurring", flowId })),
    ...(scenario.includedFutureCashFlowIds ?? []).map((flowId) => ({ kind: "future", flowId })),
  ];
  await insertPlanningRows(
    tx,
    jobMoveFlowLink,
    refs.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  const policy = scenario.employerPensionPolicy;
  if (policy) await tx.insert(jobMovePensionPolicy).values({ ...key, ...policy });
  if (policy?.kind === "matching") {
    await insertPlanningRows(
      tx,
      jobMovePensionTier,
      policy.tiers.map((row, ordinal) => ({ ...key, ...row, ordinal })),
    );
  }
}

export async function validateScenarioFlowReferences(
  tx: ReadDatabase,
  householdId: string,
  scenarios: JobMoveScenario[],
) {
  if (!scenarios.length) return;
  const [recurring, future] = await Promise.all([
    planRows(tx, householdId, "recurring_flow"),
    planRows(tx, householdId, "future_cash_flow"),
  ]);
  const recurringIds = new Set(currentPlans(recurring).map(storedId));
  const futureIds = new Set(currentPlans(future).map(storedId));
  for (const scenario of scenarios) {
    if (
      scenario.replacedRecurringFlowIds.some((id) => !recurringIds.has(id)) ||
      scenario.includedFutureCashFlowIds?.some((id) => !futureIds.has(id))
    ) {
      throw new FinanceValidationError(
        "A job scenario references a recurring or future cash flow that is no longer active",
      );
    }
  }
}

export async function saveJobMoveScenarios(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: JobMoveScenario[],
  accounts: Accounts,
  people: People,
) {
  const versions = await planRows(tx, householdId, "job_move_scenario");
  const current = await readJobMoveScenarios(tx, householdId, versions);
  const currentById = allById(current, "job scenario");
  const desired = input.map((value) => {
    const scenario = JobMoveScenarioSchema.parse(value);
    return {
      ...scenario,
      // Older clients submit the whole job move without the comparison settings.
      consultancyComparison:
        scenario.consultancyComparison ?? currentById.get(scenario.id)?.consultancyComparison,
      createdAt: new Date(scenario.createdAt).toISOString(),
      updatedAt: new Date(scenario.updatedAt).toISOString(),
      includedFutureCashFlowIds: scenario.includedFutureCashFlowIds?.length
        ? scenario.includedFutureCashFlowIds
        : undefined,
    };
  });
  allById(desired, "job scenario");
  await validateScenarioFlowReferences(tx, householdId, desired);
  await saveChangedPlans(
    { tx, householdId, actorUserId },
    "job_move_scenario",
    versions,
    current,
    desired,
    (key, scenario) => writeJobMove(tx, key, scenario, accounts, people),
  );
}

type TaxEvidence = TaxPositionData["profiles"][number]["evidence"];
type EvidenceColumns = {
  evidenceKind: string;
  evidenceTiming: string | null;
  evidenceSourceRecordId: string;
  evidenceDetail: string;
};

function taxEvidence(row: EvidenceColumns) {
  return {
    kind: row.evidenceKind,
    timing: row.evidenceTiming ?? undefined,
    sourceRecordId: row.evidenceSourceRecordId,
    detail: row.evidenceDetail,
  };
}

function evidenceColumns(evidence: TaxEvidence) {
  return {
    evidenceKind: evidence.kind,
    evidenceTiming: evidence.timing,
    evidenceSourceRecordId: evidence.sourceRecordId,
    evidenceDetail: evidence.detail,
  };
}

function projectTaxItem<T extends EvidenceColumns & { accountId: string | null; memberId: string }>(
  row: T,
  references: References,
) {
  return {
    ...nullableValues(row),
    memberId: externalKey(references.members, row.memberId),
    accountId: externalKey(references.accounts, row.accountId),
    evidence: taxEvidence(row),
  };
}

export async function readTaxPosition(
  db: ReadDatabase,
  householdId: string,
  version?: PlanRow,
  refs?: References,
) {
  if (!version) return undefined;
  const ids = [version.id];
  const [plans, profiles, income, disposals, contributions, unsupportedCases, refsForTax] = await Promise.all(
    [
      db
        .select()
        .from(taxPositionPlan)
        .where(planScope(taxPositionPlan, householdId, ids)),
      db
        .select()
        .from(taxProfilePlan)
        .where(planScope(taxProfilePlan, householdId, ids))
        .orderBy(taxProfilePlan.ordinal),
      db
        .select()
        .from(taxIncomePlan)
        .where(planScope(taxIncomePlan, householdId, ids))
        .orderBy(taxIncomePlan.ordinal),
      db
        .select()
        .from(taxDisposalPlan)
        .where(planScope(taxDisposalPlan, householdId, ids))
        .orderBy(taxDisposalPlan.ordinal),
      db
        .select()
        .from(taxContributionPlan)
        .where(planScope(taxContributionPlan, householdId, ids))
        .orderBy(taxContributionPlan.ordinal),
      db
        .select()
        .from(taxUnsupportedCase)
        .where(planScope(taxUnsupportedCase, householdId, ids))
        .orderBy(taxUnsupportedCase.ordinal),
      refs ?? householdReferenceKeys(db, householdId),
    ],
  );
  return TaxPositionDataSchema.parse({
    taxYear: plans[0]?.taxYear,
    profiles: profiles.map((row) => ({
      ...row,
      memberId: externalKey(refsForTax.members, row.memberId),
      evidence: taxEvidence(row),
    })),
    income: income.map((row) => projectTaxItem(row, refsForTax)),
    disposals: disposals.map((row) => projectTaxItem(row, refsForTax)),
    contributions: contributions.map((row) => projectTaxItem(row, refsForTax)),
    unsupportedCases,
  });
}

async function writeTaxPosition(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  data: TaxPositionData,
  accounts: Accounts,
  people: People,
) {
  await tx.insert(taxPositionPlan).values({ ...key, taxYear: data.taxYear });
  function taxOwner<T extends { memberId: string; evidence: TaxEvidence }>(row: T, ordinal: number) {
    return {
      ...key,
      ...row,
      ordinal,
      memberId: memberKey(people, row.memberId),
      ...evidenceColumns(row.evidence),
    };
  }
  await insertPlanningRows(tx, taxProfilePlan, data.profiles.map((row, ordinal) => taxOwner(row, ordinal)));
  await insertPlanningRows(
    tx,
    taxIncomePlan,
    data.income.map((row, ordinal) => ({
      ...taxOwner(row, ordinal),
      accountId: accountKey(accounts, row.accountId),
    })),
  );
  await insertPlanningRows(
    tx,
    taxDisposalPlan,
    data.disposals.map((row, ordinal) => ({
      ...taxOwner(row, ordinal),
      accountId: requirePlanningAccount(accounts, row.accountId).id,
    })),
  );
  await insertPlanningRows(
    tx,
    taxContributionPlan,
    data.contributions.map((row, ordinal) => ({
      ...taxOwner(row, ordinal),
      accountId: requirePlanningAccount(accounts, row.accountId).id,
    })),
  );
  await insertPlanningRows(
    tx,
    taxUnsupportedCase,
    data.unsupportedCases.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
}

export async function saveTaxPosition(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: TaxPositionData,
  accounts: Accounts,
  people: People,
) {
  const data = TaxPositionDataSchema.parse(input);
  const [previous] = currentPlans(await planRows(tx, householdId, "tax_position"));
  if (equalRecords(data, await readTaxPosition(tx, householdId, previous))) return;
  const version = await appendPlan(
    { tx, householdId, actorUserId },
    "tax_position",
    "household-tax-position",
    previous,
  );
  await writeTaxPosition(tx, { householdId, planId: version.id }, data, accounts, people);
}

export async function readFxDecisions(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const active = currentPlans(versions);
  if (active.length === 0) return [];
  const ids = active.map(({ id }) => id);
  const [plans, rates, reconciliations] = await Promise.all([
    db
      .select()
      .from(fxDecisionPlan)
      .where(planScope(fxDecisionPlan, householdId, ids)),
    db
      .select()
      .from(fxDecisionRate)
      .where(planScope(fxDecisionRate, householdId, ids)),
    db
      .select()
      .from(fxDecisionReconciliation)
      .where(planScope(fxDecisionReconciliation, householdId, ids)),
  ]);
  const byPlan = planningRow(plans);
  const ratesByPlan = childrenByPlan(rates);
  const reconciliationByPlan = planningRow(reconciliations);
  return active.map((version) => {
    const row = byPlan.get(version.id);
    if (!row) throw new Error("Missing saved FX decision");
    const quotes = ratesByPlan.get(version.id) ?? [];
    const reference = quotes.find(({ kind }) => kind === "reference");
    const quote = quotes.find(({ kind }) => kind === "quote");
    const reconciliation = reconciliationByPlan.get(version.id);
    const sourced = (row: typeof fxDecisionRate.$inferSelect | undefined) =>
      row && { ...row, source: { ...row, observedAt: row.observedAt.toISOString() } };
    return ForeignExchangeDecisionRecordSchema.parse({
      ...row,
      id: storedId(version),
      savedAt: row.savedAt.toISOString(),
      assumptions: {
        ...row,
        comparedAt: row.comparedAt.toISOString(),
        referenceRate: sourced(reference),
        providerQuote: sourced(quote),
      },
      reconciliation: reconciliation && {
        ...reconciliation,
        completedAt: reconciliation.completedAt.toISOString(),
      },
    });
  });
}

async function writeFxDecision(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  data: ForeignExchangeDecisionRecord,
) {
  const { assumptions, reconciliation } = data;
  await tx.insert(fxDecisionPlan).values({
    ...key,
    ...data,
    ...assumptions,
    savedAt: new Date(data.savedAt),
    comparedAt: new Date(assumptions.comparedAt),
  });
  const { referenceRate, providerQuote } = assumptions;
  await tx.insert(fxDecisionRate).values([
    {
      ...key,
      ...referenceRate.source,
      observedAt: new Date(referenceRate.source.observedAt),
      rate: referenceRate.rate,
      kind: "reference",
    },
    {
      ...key,
      ...providerQuote,
      ...providerQuote.source,
      observedAt: new Date(providerQuote.source.observedAt),
      kind: "quote",
    },
  ]);
  if (reconciliation) {
    await tx
      .insert(fxDecisionReconciliation)
      .values({ ...key, ...reconciliation, completedAt: new Date(reconciliation.completedAt) });
  }
}

function canonicalFxDecision(data: ForeignExchangeDecisionRecord) {
  // Validate each date before conversion, then compare source times in the same time zone.
  const timestamp = (value: string) => new Date(ForeignExchangeDecisionRecordSchema.shape.savedAt.parse(value)).toISOString();
  const { assumptions, reconciliation } = data;
  const rate = <T extends typeof assumptions.referenceRate>(value: T) => ({
    ...value,
    source: { ...value.source, observedAt: timestamp(value.source.observedAt) },
  });
  const result = ForeignExchangeDecisionRecordSchema.parse({
    ...data,
    savedAt: timestamp(data.savedAt),
    assumptions: {
      ...assumptions,
      comparedAt: timestamp(assumptions.comparedAt),
      referenceRate: rate(assumptions.referenceRate),
      providerQuote: rate(assumptions.providerQuote),
    },
    reconciliation: reconciliation && {
      ...reconciliation,
      completedAt: timestamp(reconciliation.completedAt),
    },
  });
  if (result.reconciliation && result.reconciliation.completedAt < result.savedAt) {
    throw new FinanceValidationError("Completed conversion cannot predate the FX decision");
  }
  return result;
}

export async function saveFxDecisions(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: ForeignExchangeDecisionRecord[],
) {
  const desired = input.map(canonicalFxDecision);
  const byId = allById(desired, "FX decision");
  const versions = await planRows(tx, householdId, "fx_decision");
  const current = await readFxDecisions(tx, householdId, versions);
  for (const record of current) {
    const next = byId.get(record.id);
    if (!next || !equalRecords(record, { ...next, reconciliation: record.reconciliation })) {
      throw new FinanceValidationError("Saved FX assumptions cannot be edited");
    }
  }
  await saveChangedPlans(
    { tx, householdId, actorUserId },
    "fx_decision",
    versions,
    current,
    desired,
    (key, record) => writeFxDecision(tx, key, record),
  );
}

export async function readHouseholdScenarios(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const active = currentPlans(versions);
  if (!active.length) return [];
  const ids = active.map(row=>row.id);
  const [plans, members, events, savings, overrides, changes, rentals, landlords, quotes, policies, keys] = await Promise.all([
    db.select().from(householdScenarioPlan).where(planScope(householdScenarioPlan, householdId, ids)),
    db.select().from(householdScenarioMember).where(planScope(householdScenarioMember, householdId, ids)).orderBy(householdScenarioMember.ordinal),
    db.select().from(householdScenarioEvent).where(planScope(householdScenarioEvent, householdId, ids)).orderBy(householdScenarioEvent.ordinal),
    db.select().from(scenarioSaving).where(planScope(scenarioSaving,householdId,ids)).orderBy(scenarioSaving.ordinal),
    db.select().from(scenarioAllocation).where(planScope(scenarioAllocation,householdId,ids)).orderBy(scenarioAllocation.ordinal),
    db.select().from(scenarioPropertyChange).where(planScope(scenarioPropertyChange,householdId,ids)).orderBy(scenarioPropertyChange.ordinal),
    db.select().from(scenarioRental).where(planScope(scenarioRental,householdId,ids)),
    db.select().from(scenarioLandlord).where(planScope(scenarioLandlord,householdId,ids)).orderBy(scenarioLandlord.ordinal),
    db.select().from(scenarioQuote).where(planScope(scenarioQuote,householdId,ids)).orderBy(scenarioQuote.ordinal),
    db.select().from(scenarioProtection).where(planScope(scenarioProtection,householdId,ids)),
    householdReferenceKeys(db,householdId),
  ]);
  const byId=planningRow(plans);
  const people=childrenByPlan(members);
  const timeline=childrenByPlan(events);
  const schedules=childrenByPlan(savings);
  const amounts=childrenByPlan(overrides);
  const cover=planningRow(policies);
  const alternatives=childrenByPlan(quotes);
  const properties=planningRow(rentals);
  const transitions=childrenByPlan(changes);
  const owners=childrenByPlan(landlords);
  function protectionSettings(id:string) {
    const policy=cover.get(id);
    if (!policy) return;
    return {
      ...nullableValues(policy),
      alternatives:alternatives.get(id)?.map(q=>nullableValues(q)),
      memberId:externalKey(keys.members,policy.personId),
      sickness:policy.esa ? nullableValues({
        annualPay:policy.annualPay, weeklyEarnings:policy.weeklyEarnings, jurisdiction:policy.jurisdiction,
        esa:policy.esa, esaUntil:policy.esaUntil, creditSsp:policy.creditSsp, otherIncome:policy.otherIncome,
        pensionFrom:policy.pensionFrom, weeklyPension:policy.weeklyPension,
      }) : undefined,
      retirementTest:policy.retirementPersonId ? {
        memberId:externalKey(keys.members,policy.retirementPersonId), until:policy.retirementUntil,
      } : undefined,
    };
  }
  function settings(id:string) {
    const row=byId.get(id);
    if (!row) throw new Error("Missing household scenario");
    const property=properties.get(id);
    return {
      ...nullableValues(row),
      riskMix:readMix(row),
      propertyChanges:transitions.get(id)?.map(c=>({...c,propertyId:externalKey(keys.accounts,c.propertyId)})),
      rental:property && {...nullableValues(property),owners:owners.get(id)?.map(o=>({...o,memberId:externalKey(keys.members,o.personId)}))},
      protection:protectionSettings(id),
      savings:row.savingReserve == null ? undefined : {
        reserve:row.savingReserve, transfers:row.savingTransfers,
        targets:(schedules.get(id) ?? []).map(t=>({accountId:externalKey(keys.accounts,t.accountId),amount:t.amount,start:t.start,until:t.until ?? undefined})),
      },
      optimiser:row.monthlyBudget == null ? undefined : {
        monthlyBudget:row.monthlyBudget, essentialMonthly:row.essentialMonthly,
        reserveMonths:row.reserveMonths, minimumSuccess:row.minimumSuccess, validationTrials:row.validationTrials ?? undefined,
      },
      allocation:row.allocationCost == null ? undefined : {
        cost:row.allocationCost, source:externalKey(keys.accounts,row.allocationSource),
        overrides:(amounts.get(id) ?? []).map(a=>({accountId:externalKey(keys.accounts,a.accountId),amount:a.amount})),
      },
    };
  }
  return active.map(version=>HouseholdScenarioSchema.parse({
    ...settings(version.id),
    id:storedId(version),
    scopeMemberId:externalKey(keys.members,byId.get(version.id)?.scopePersonId ?? null),
    events:timeline.get(version.id)?.map(row=>({
      niCredits:row.creditFrom ? {from:row.creditFrom,through:row.creditThrough} : undefined,
      ...nullableValues(row), id:row.eventKey, memberId:externalKey(keys.members,row.personId),
      propertyId:externalKey(keys.accounts,row.propertyId), cashId:externalKey(keys.accounts,row.cashId),
      mortgageId:externalKey(keys.accounts,row.mortgageId),
    })),
    members:people.get(version.id)?.map(row=>({
      ...nullableValues(row),
      memberId: externalKey(keys.members,row.personId),
      pensionAccountId: externalKey(keys.accounts,row.pensionAccountId),
      sipp:row.sippAccountId ? {
        accountId:externalKey(keys.accounts,row.sippAccountId),transferAmount:row.transferAmount,
        intervalMonths:row.intervalMonths,fee:row.transferFee,cashMonth:row.cashMonth,
        workplaceFee:row.workplaceFee,sippFee:row.sippFee,
      } : undefined,
    })),
  }));
}

export async function saveHouseholdScenarios(
  tx: FinanceCommandDatabase, householdId:string, actorUserId:string,
  input:HouseholdScenario[], accounts:Accounts, people:People,
){
  const desired=input.map(item=> HouseholdScenarioSchema.parse(item));
  allById(desired,"household scenario");
  const versions=await planRows(tx,householdId,"household_scenario");
  const current=await readHouseholdScenarios(tx,householdId,versions);
  await saveChangedPlans({ tx, householdId, actorUserId },"household_scenario",versions,current,desired,async(key,scenario)=>{
    const {name,currency,endDate,annualSpending,members,scopeMemberId,events,riskMix,compareId,allocation,protection}=scenario;
    await tx.insert(householdScenarioPlan).values({
      ...key,name,currency,endDate,annualSpending,compareId,...riskColumns(riskMix),
      ...scenario.optimiser,
      savingReserve:scenario.savings?.reserve,savingTransfers:scenario.savings?.transfers,
      allocationSource:accountKey(accounts,allocation?.source),allocationCost:allocation?.cost,
      scopePersonId:scopeMemberId ? memberKey(people,scopeMemberId) : undefined});
    await insertPlanningRows(tx,householdScenarioMember,members.map(({memberId,pensionAccountId,sipp,...member},ordinal)=>({
      ...key,...member,ordinal,
      personId:memberKey(people,memberId),
      pensionAccountId:accountKey(accounts,pensionAccountId),
      sippAccountId:accountKey(accounts,sipp?.accountId),transferAmount:sipp?.transferAmount,
      intervalMonths:sipp?.intervalMonths,transferFee:sipp?.fee,cashMonth:sipp?.cashMonth,
      workplaceFee:sipp?.workplaceFee,sippFee:sipp?.sippFee,
    })));
    if (scenario.propertyChanges) await insertPlanningRows(tx,scenarioPropertyChange,scenario.propertyChanges.map(({propertyId,...c},ordinal)=>{
      const a=requirePlanningAccount(accounts,propertyId);
      if(a.assetType!=="property" || a.currency!=="GBP") throw new FinanceValidationError("Choose a GBP property.");
      return {...key,...c,ordinal,propertyId:a.id};
    }));
    if (scenario.rental) {
      const {owners,...property}=scenario.rental;
      await tx.insert(scenarioRental).values({...key,...property});
      await insertPlanningRows(tx,scenarioLandlord,owners.map(({memberId,...o},ordinal)=>({...key,...o,ordinal,personId:memberKey(people,memberId)})));
    }
    if (protection) {
      const {alternatives = [], sickness, retirementTest, ...policy}=protection;
      await tx.insert(scenarioProtection).values({
        ...key,...policy,...sickness,personId:memberKey(people,policy.memberId),
        retirementPersonId:retirementTest && memberKey(people,retirementTest.memberId),
        retirementUntil:retirementTest?.until,
      });
      await insertPlanningRows(tx,scenarioQuote,alternatives.map((quote,ordinal)=>({...key,...quote,ordinal})));
    }
    if (scenario.savings?.targets.length) await insertPlanningRows(tx,scenarioSaving,scenario.savings.targets.map(({accountId,...target},ordinal)=>({
      ...key,...target,ordinal,accountId:requirePlanningAccount(accounts,accountId).id,
    })));
    if (allocation) await insertPlanningRows(tx,scenarioAllocation,allocation.overrides.map(({accountId,amount},ordinal)=>({
      ...key,ordinal,amount,accountId:requirePlanningAccount(accounts,accountId).id,
    })));
    if (events) await insertPlanningRows(tx,householdScenarioEvent,events.map((event,ordinal)=>({
      ...event,...key,eventKey:event.id,ordinal,
      ...(event.kind==="break" && {creditFrom:event.niCredits?.from,creditThrough:event.niCredits?.through}),
      personId:"memberId" in event ? memberKey(people,event.memberId) : undefined,
      ...(event.kind === "move" && {
        propertyId: accountKey(accounts, event.propertyId),
        cashId: accountKey(accounts, event.cashId),
        mortgageId: accountKey(accounts, event.mortgageId),
      }),
    })));
  });
}

export async function readSavingScenarios(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const active = currentPlans(versions);
  if (!active.length) return [];
  const ids = active.map(row=>row.id);
  const [plans, tiers, keys] = await Promise.all([
    db.select().from(savingScenarioPlan).where(planScope(savingScenarioPlan, householdId, ids)),
    db.select().from(savingScenarioTier).where(planScope(savingScenarioTier, householdId, ids)).orderBy(savingScenarioTier.employeeRateUpToBasisPoints),
    householdReferenceKeys(db, householdId),
  ]);
  const byId = planningRow(plans);
  const matches = childrenByPlan(tiers);
  return active.map(version=>{
    const row = byId.get(version.id);
    if (!row) throw new Error("Missing saving scenario");
    return SavingScenarioSchema.parse({
      ...nullableValues(row), id: storedId(version),
      memberId: externalKey(keys.members, row.personId),
      tiers: matches.get(version.id) ?? [],
    });
  });
}

export async function saveSavingScenarios(
  tx: FinanceCommandDatabase, householdId: string, actorUserId: string,
  input: SavingScenario[], people: People,
) {
  const desired = input.map(item => SavingScenarioSchema.parse(item));
  allById(desired,"saving scenario");
  const versions = await planRows(tx,householdId,"saving_scenario");
  const current = await readSavingScenarios(tx,householdId,versions);
  await saveChangedPlans({ tx, householdId, actorUserId },"saving_scenario",versions,current,desired,async(key,scenario)=>{
    const {id: _id, memberId, tiers, ...fields} = scenario;
    await tx.insert(savingScenarioPlan).values({...key,...fields,personId:memberKey(people,memberId)});
    await insertPlanningRows(tx,savingScenarioTier,tiers.map(tier=>({...key,...tier})));
  });
}

export async function readFundScenarios(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const active = currentPlans(versions).sort((a, b) => storedId(a).localeCompare(storedId(b)));
  if (!active.length) return [];
  const ids = active.map(row => row.id);
  const [plans, entries, keys] = await Promise.all([
    db.select().from(fundScenarioPlan).where(planScope(fundScenarioPlan, householdId, ids)),
    db.select().from(brokerEntryRow).where(planScope(brokerEntryRow,householdId,ids)).orderBy(brokerEntryRow.ordinal),
    householdReferenceKeys(db, householdId),
  ]);
  const byId = planningRow(plans);
  const history = childrenByPlan(entries);
  return active.map(version => {
    const row = byId.get(version.id);
    if (!row) throw new Error("Missing fund scenario");
    const {planId: _plan, householdId: _household, personId, accountId, ...fields} = row;
    return FundScenarioSchema.parse({
      entries:history.get(version.id)?.map(({ref,date,kind,units,amount,fees})=>({
        ref, date, kind, units: new Decimal(units).toFixed(), amount, fees,
      })),
      ...nullableValues(fields), id: storedId(version),
      memberId: externalKey(keys.members, personId),
      accountId: externalKey(keys.accounts, accountId),
    });
  });
}

export async function saveFundScenarios(
  tx: FinanceCommandDatabase, householdId: string, actorUserId: string,
  input: FundScenario[], accounts: Accounts, people: People,
) {
  const desired = input.map(item => {
    const scenario = FundScenarioSchema.parse(item);
    for (const entry of scenario.entries ?? []) entry.units = new Decimal(entry.units).toFixed();
    return scenario;
  });
  allById(desired,"fund scenario");
  const issue = fundLinkIssue(desired);
  if (issue) throw new FinanceValidationError(issue);
  const ownership = await readAccountOwnership(tx, householdId);
  for (const {accountId, memberId} of desired) {
    if (!accountId) continue;
    const account = requirePlanningAccount(accounts, accountId);
    if (account.taxWrapper !== "taxable" || account.currency !== "GBP" || account.assetType !== "stocks" ||
      account.closedOn || !ownership.get(accountId)?.some(owner => owner.memberId === memberId && owner.share === 1))
      throw new FinanceValidationError("Choose an open GBP taxable equity account owned solely by this person");
  }
  const versions = await planRows(tx,householdId,"fund_scenario");
  const current = await readFundScenarios(tx,householdId,versions);
  await saveChangedPlans({ tx, householdId, actorUserId },"fund_scenario",versions,current,desired,async(key,scenario)=>{
    const {id: _id, memberId, accountId, entries, ...fields} = scenario;
    await tx.insert(fundScenarioPlan).values({
      ...key, ...fields, personId: memberKey(people,memberId), accountId: accountKey(accounts,accountId),
    });
    if (entries) await insertPlanningRows(tx,brokerEntryRow,entries.map((entry,ordinal)=>({...key,...entry,ordinal})));
  });
}
