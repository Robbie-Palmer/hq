import { and, eq } from "drizzle-orm";
import {
  PropertyIndexHistoryDefinitionSchema,
  type PropertyIndexHistoryDefinition,
} from "personal-finance-contracts/property-history";
import { FinanceValidationError, type FinanceCommandDatabase } from "./finance-repository";
import {
  allById,
  childrenByPlan,
  insertPlanningRows,
  planRows,
  planScope,
  requirePlanningAccount,
  saveChangedPlans,
  type Accounts,
  type PlanKey,
  type PlanRow,
  type ReadDatabase,
} from "./planning-versions";
import { financialAccount } from "./project-schema";
import {
  propertyHistoryPlan,
  propertyHistorySeries,
  propertyHistoryTarget,
  propertyHistoryValuation,
} from "./scenario-schema";

function valuationProjection(row: typeof propertyHistoryValuation.$inferSelect) {
  return {
    ...row,
    currency: "GBP",
    revisionNote: row.revisionNote ?? undefined,
    source: {
      kind: row.sourceKind,
      name: row.sourceName,
      date: row.sourceDate,
      dateKind: row.sourceDateKind,
      geography: {
        name: row.geographyName,
        code: row.geographyCode ?? undefined,
        precision: row.geographyPrecision,
      },
    },
    uncertainty:
      row.uncertaintyExplanation == null
        ? {
            kind: "indicative-range",
            lower: row.lower,
            upper: row.upper,
            confidence: "indicative",
            rule: row.rangeRule,
          }
        : { kind: "point", explanation: row.uncertaintyExplanation },
    freshness: { assessedAt: row.assessedAt, staleAfterDays: row.staleAfterDays },
  };
}

export async function readPropertyHistories(db: ReadDatabase, householdId: string, versions: PlanRow[]) {
  const ids = versions.filter(({ isDeleted }) => !isDeleted).map(({ id }) => id);
  if (!ids.length) return [];
  const [plans, dates, series, values] = await Promise.all([
    db
      .select({ plan: propertyHistoryPlan, accountId: financialAccount.externalKey })
      .from(propertyHistoryPlan)
      .innerJoin(
        financialAccount,
        and(
          eq(financialAccount.householdId, propertyHistoryPlan.householdId),
          eq(financialAccount.id, propertyHistoryPlan.accountId),
        ),
      )
      .where(planScope(propertyHistoryPlan, householdId, ids)),
    db
      .select()
      .from(propertyHistoryTarget)
      .where(planScope(propertyHistoryTarget, householdId, ids))
      .orderBy(propertyHistoryTarget.ordinal),
    db
      .select()
      .from(propertyHistorySeries)
      .where(planScope(propertyHistorySeries, householdId, ids))
      .orderBy(propertyHistorySeries.ordinal),
    db
      .select()
      .from(propertyHistoryValuation)
      .where(planScope(propertyHistoryValuation, householdId, ids))
      .orderBy(propertyHistoryValuation.ordinal),
  ]);
  const datesByPlan = childrenByPlan(dates);
  const seriesByPlan = childrenByPlan(series);
  const valuesByPlan = childrenByPlan(values);
  return plans.map(({ plan, accountId }) =>
    PropertyIndexHistoryDefinitionSchema.parse({
      accountId,
      datasetVersion: plan.datasetVersion,
      valueSelection:
        plan.selectedValuationId == null
          ? { mode: "automatic-index" }
          : { mode: "recorded-value", valuationId: plan.selectedValuationId },
      input: {
        anchorValuationId: plan.anchorValuationId,
        targetDates: datesByPlan.get(plan.planId)?.map(({ date }) => date) ?? [],
        seriesHierarchy: seriesByPlan.get(plan.planId) ?? [],
        recordedValuations: (valuesByPlan.get(plan.planId) ?? []).map(valuationProjection),
        confidencePolicy: {
          assessedAt: plan.assessedAt,
          staleAfterDays: plan.staleAfterDays,
          rangePercent: plan.rangePercent,
          rangeRule: plan.rangeRule,
        },
      },
    }),
  );
}

async function writePropertyHistory(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  history: PropertyIndexHistoryDefinition,
  accountId: string,
) {
  const { input, valueSelection } = history;
  await tx.insert(propertyHistoryPlan).values({
    ...key,
    ...input.confidencePolicy,
    accountId,
    datasetVersion: history.datasetVersion,
    anchorValuationId: input.anchorValuationId,
    selectedValuationId: valueSelection.mode === "recorded-value" ? valueSelection.valuationId : undefined,
  });
  await insertPlanningRows(
    tx,
    propertyHistoryTarget,
    input.targetDates.map((date, ordinal) => ({ ...key, date, ordinal })),
  );
  await insertPlanningRows(
    tx,
    propertyHistorySeries,
    input.seriesHierarchy.map((row, ordinal) => ({ ...key, ...row, ordinal })),
  );
  await insertPlanningRows(
    tx,
    propertyHistoryValuation,
    input.recordedValuations.map((row, ordinal) => {
      const { source, uncertainty } = row;
      const range = uncertainty.kind === "indicative-range" ? uncertainty : undefined;
      return {
        ...key,
        ...row,
        ...row.freshness,
        ordinal,
        sourceKind: source.kind,
        sourceName: source.name,
        sourceDate: source.date,
        sourceDateKind: source.dateKind,
        geographyName: source.geography.name,
        geographyCode: source.geography.code,
        geographyPrecision: source.geography.precision,
        uncertaintyExplanation: uncertainty.kind === "point" ? uncertainty.explanation : undefined,
        lower: range?.lower,
        upper: range?.upper,
        rangeRule: range?.rule,
      };
    }),
  );
}

export async function savePropertyHistories(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: PropertyIndexHistoryDefinition[],
  accounts: Accounts,
) {
  const desired = input.map((record) => PropertyIndexHistoryDefinitionSchema.parse(record));
  const withId = (record: PropertyIndexHistoryDefinition) => ({ ...record, id: record.accountId });
  allById(desired.map(withId), "property history");
  const versions = await planRows(tx, householdId, "property_history");
  const current = await readPropertyHistories(tx, householdId, versions);
  await saveChangedPlans(
    tx,
    householdId,
    actorUserId,
    "property_history",
    versions,
    current.map(withId),
    desired.map(withId),
    (key, history) => {
      const account = requirePlanningAccount(accounts, history.accountId);
      if (account.assetType !== "property" || account.currency !== "GBP")
        throw new FinanceValidationError("Property histories require a GBP property account");
      return writePropertyHistory(tx, key, history, account.id);
    },
  );
}
