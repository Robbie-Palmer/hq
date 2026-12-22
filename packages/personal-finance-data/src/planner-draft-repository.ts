import { and, eq } from "drizzle-orm";
import {
  PlannerDraftSchema,
  RetirementStressDraftSchema,
  type PlannerDraft,
  type RetirementStressDraft,
} from "personal-finance-contracts/planner-drafts";
import { FinanceValidationError, type FinanceCommandDatabase } from "./finance-repository";
import {
  readMix, riskColumns,
  appendPlan, equalRecords,
  insertPlanningRows,
  planRows,
  planScope,
  requirePlanningAccount,
  type Accounts,
  type PlanRow,
  type ReadDatabase,
} from "./planning-versions";
import { financialAccount } from "./project-schema";
import {
  growthDraftAccount,
  growthDraftFlow,
  growthDraftPlan,
  retirementDraftAssumptions,
  retirementExploration, retirementAccess,
  retirementDraftPlan,
} from "./scenario-schema";

function readGrowthFlow(row?: typeof growthDraftFlow.$inferSelect) {
  return (
    row && {
      ...row,
      endDate: row.endDate ?? undefined,
      source: row.source ?? undefined,
      dedupeKey: row.dedupeKey ?? undefined,
    }
  );
}

export async function readGrowthDraft(db: ReadDatabase, householdId: string, version?: PlanRow) {
  if (!version) return undefined;
  const ids = [version.id];
  const [[plan], accounts, flows] = await Promise.all([
    db
      .select()
      .from(growthDraftPlan)
      .where(planScope(growthDraftPlan, householdId, ids)),
    db
      .select({ id: financialAccount.externalKey })
      .from(growthDraftAccount)
      .innerJoin(
        financialAccount,
        and(
          eq(financialAccount.householdId, growthDraftAccount.householdId),
          eq(financialAccount.id, growthDraftAccount.accountId),
        ),
      )
      .where(planScope(growthDraftAccount, householdId, ids))
      .orderBy(growthDraftAccount.ordinal),
    db
      .select()
      .from(growthDraftFlow)
      .where(planScope(growthDraftFlow, householdId, ids)),
  ]);
  if (!plan) throw new Error("Missing saved compound growth plan");
  return PlannerDraftSchema.parse({
    ...plan,
    id: plan.draftId,
    selectedAccountIds: accounts.map(({ id }) => id),
    returnConvention: { kind: plan.returnConvention, compoundingPeriods: plan.compoundingPeriods },
    recurringFlow: readGrowthFlow(flows.find(({ role }) => role === "recurring")),
    oneOffFlow: readGrowthFlow(flows.find(({ role }) => role === "one-off")),
  });
}

export async function readRetirementDraft(db: ReadDatabase, householdId: string, version?: PlanRow) {
  if (!version) return undefined;
  const ids = [version.id];
  const [[row], assumptionSets, [settings], dates] = await Promise.all([
    db
      .select({ plan: retirementDraftPlan, housingPropertyId: financialAccount.externalKey })
      .from(retirementDraftPlan)
      .leftJoin(
        financialAccount,
        and(
          eq(financialAccount.householdId, retirementDraftPlan.householdId),
          eq(financialAccount.id, retirementDraftPlan.housingPropertyId),
        ),
      )
      .where(planScope(retirementDraftPlan, householdId, ids)),
    db
      .select()
      .from(retirementDraftAssumptions)
      .where(planScope(retirementDraftAssumptions, householdId, ids))
      .orderBy(retirementDraftAssumptions.ordinal),
    db.select().from(retirementExploration).where(planScope(retirementExploration,householdId,ids)),
    db.select({accountId:financialAccount.externalKey,date:retirementAccess.date})
      .from(retirementAccess).innerJoin(financialAccount, and(
        eq(financialAccount.id,retirementAccess.accountId),eq(financialAccount.householdId,retirementAccess.householdId)))
      .where(planScope(retirementAccess,householdId,ids)).orderBy(retirementAccess.ordinal),
  ]);
  if (!row) throw new Error("Missing saved retirement plan");
  const { plan, housingPropertyId } = row;
  const exploration = settings && {
    ...Object.fromEntries(Object.entries(settings).filter(([,v])=>v != null)),
    riskMix: readMix(settings),
    accessDates: dates.length ? dates : undefined,
  };
  return RetirementStressDraftSchema.parse({
    ...plan,
    currency: plan.currency ?? undefined,
    pensionAccessOverride: plan.pensionAccessOverride ?? undefined,
    housingPropertyId: housingPropertyId ?? undefined,
    assumptionSets,
    exploration,
  });
}

export async function saveGrowthDraft(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: PlannerDraft,
  accounts: Accounts,
) {
  const data = PlannerDraftSchema.parse(input);
  const [previous] = await planRows(tx, householdId, "growth_draft");
  if (previous && equalRecords(data, await readGrowthDraft(tx, householdId, previous))) return;
  const version = await appendPlan({ tx, householdId, actorUserId }, "growth_draft", "compound-growth", previous);
  const key = { householdId, planId: version.id };
  await tx.insert(growthDraftPlan).values({
    ...key,
    ...data,
    draftId: data.id,
    returnConvention: data.returnConvention.kind,
    compoundingPeriods:
      data.returnConvention.kind === "nominal-annual" ? data.returnConvention.compoundingPeriods : undefined,
  });
  await insertPlanningRows(
    tx,
    growthDraftAccount,
    data.selectedAccountIds.map((id, ordinal) => ({
      ...key,
      accountId: requirePlanningAccount(accounts, id).id,
      ordinal,
    })),
  );
  await tx.insert(growthDraftFlow).values([
    { ...key, ...data.recurringFlow, role: "recurring" },
    { ...key, ...data.oneOffFlow, role: "one-off" },
  ]);
}

function retirementPropertyId(data: RetirementStressDraft, accounts: Accounts) {
  if (!data.housingPropertyId) return undefined;
  const property = requirePlanningAccount(accounts, data.housingPropertyId);
  if (property.assetType !== "property" || property.currency !== data.currency) {
    throw new FinanceValidationError("Choose a household property in the retirement draft currency");
  }
  return property.id;
}

export async function saveRetirementDraft(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: RetirementStressDraft,
  accounts: Accounts,
) {
  const data = RetirementStressDraftSchema.parse(input);
  const housingPropertyId = retirementPropertyId(data, accounts);
  const [previous] = await planRows(tx, householdId, "retirement_draft");
  if (previous && equalRecords(data, await readRetirementDraft(tx, householdId, previous))) return;
  const version = await appendPlan(
    { tx, householdId, actorUserId },
    "retirement_draft",
    "retirement-stress",
    previous,
  );
  const key = { householdId, planId: version.id };
  await tx.insert(retirementDraftPlan).values({ ...key, ...data, housingPropertyId });
  if (data.exploration) {
    const {riskMix, accessDates, ...settings}=data.exploration;
    await tx.insert(retirementExploration).values({...key,...settings,...riskColumns(riskMix)});
    if (accessDates) await insertPlanningRows(tx,retirementAccess,accessDates.map(({accountId,date},ordinal)=>({
      ...key,ordinal,date,accountId:requirePlanningAccount(accounts,accountId).id,
    })));
  }
  await insertPlanningRows(
    tx,
    retirementDraftAssumptions,
    data.assumptionSets.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
}
