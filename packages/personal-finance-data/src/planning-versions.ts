import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { alias, type AnyPgColumn, type PgInsertValue, type PgTable } from "drizzle-orm/pg-core";
import type { RuntimeDatabase } from "./connection";
import { FinanceValidationError, type FinanceCommandDatabase } from "./finance-repository";
import { accountPlan, financialAccount, planRecord } from "./project-schema";

export type ReadDatabase = Pick<RuntimeDatabase, "select">;

type PlanningKind =
  | "future_cash_flow"
  | "planning_case"
  | "emergency_fund"
  | "forecast_assumption_set"
  | "spending_baseline"
  | "financial_decision"
  | "mortgage_scenario"
  | "job_move_scenario"
  | "tax_position"
  | "fx_decision"
  | "recurring_flow"
  | "growth_draft"
  | "retirement_draft"
  | "household_scenario"
  | "saving_scenario"
  | "fund_scenario"
  | "property_history";

export type PlanKey = { householdId: string; planId: string };

type WithId = { id: string };

export type PlanRow = Awaited<ReturnType<typeof planRows>>[number];

export async function insertPlanningRows<Table extends PgTable>(
  tx: FinanceCommandDatabase,
  table: Table,
  rows: PgInsertValue<Table>[],
) {
  // Child collections can span several stages or checklist items.
  const batchSize = 1000;
  for (let start = 0; start < rows.length; start += batchSize) {
    await tx.insert(table).values(rows.slice(start, start + batchSize));
  }
}

export function planRows(db: ReadDatabase, householdId: string, kind: PlanningKind) {
  const successor = alias(planRecord, "planning_successor");
  return db
    .select({
      id: planRecord.id,
      externalKey: planRecord.externalKey,
      logicalId: planRecord.logicalId,
      version: planRecord.version,
      acceptedAt: planRecord.acceptedAt,
      supersedesPlanId: planRecord.supersedesPlanId,
      isDeleted: planRecord.isDeleted,
    })
    .from(planRecord)
    .leftJoin(
      successor,
      and(eq(successor.householdId, planRecord.householdId), eq(successor.supersedesPlanId, planRecord.id)),
    )
    .where(
      and(
        eq(planRecord.householdId, householdId),
        eq(planRecord.planKind, kind),
        kind === "emergency_fund" || kind === "spending_baseline"
          ? eq(planRecord.isDeleted, false)
          : isNull(successor.id),
      ),
    )
    .orderBy(planRecord.createdAt, planRecord.version, planRecord.id);
}

export function planScope(
  table: { householdId: AnyPgColumn; planId: AnyPgColumn },
  householdId: string,
  planIds: string[],
) {
  return and(eq(table.householdId, householdId), inArray(table.planId, planIds));
}

export function groupRows<T>(rows: T[], keyFor: (row: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyFor(row);
    const children = result.get(key);
    if (children) children.push(row);
    else result.set(key, [row]);
  }
  return result;
}

export function childrenByPlan<T extends { planId: string }>(rows: T[]) {
  return groupRows(rows, (row) => row.planId);
}

export function storedId(row: PlanRow | undefined): string {
  if (!row?.externalKey) throw new Error("Stored household plan is missing an external ID");
  return row.externalKey;
}

export async function planningAccounts(db: ReadDatabase, householdId: string) {
  const successor = alias(planRecord, "planning_account_successor");
  const rows = await db
    .select({
      id: financialAccount.id,
      externalKey: financialAccount.externalKey,
      currency: accountPlan.currency,
      closedOn: accountPlan.closedOn,
      assetType: accountPlan.assetType,
      taxWrapper: accountPlan.taxWrapper,
      liquidity: accountPlan.liquidity,
    })
    .from(financialAccount)
    .innerJoin(
      accountPlan,
      and(
        eq(financialAccount.householdId, accountPlan.householdId),
        eq(financialAccount.id, accountPlan.accountId),
      ),
    )
    .innerJoin(
      planRecord,
      and(eq(accountPlan.householdId, planRecord.householdId), eq(accountPlan.planId, planRecord.id)),
    )
    .leftJoin(
      successor,
      and(eq(successor.householdId, planRecord.householdId), eq(successor.supersedesPlanId, planRecord.id)),
    )
    .where(
      and(
        eq(financialAccount.householdId, householdId),
        eq(planRecord.isDeleted, false),
        isNull(successor.id),
      ),
    );
  return new Map(rows.map(({ externalKey, ...account }) => [externalKey, account]));
}

export type Accounts = Awaited<ReturnType<typeof planningAccounts>>;

export function requirePlanningAccount(accounts: Accounts, accountId: string) {
  const account = accounts.get(accountId);
  if (!account) throw new FinanceValidationError("A plan references an unknown household account");
  return account;
}

export function allById<T extends WithId>(records: T[], label: string): Map<string, T> {
  const byId = new Map(records.map((record) => [record.id, record]));
  if (byId.size !== records.length) throw new FinanceValidationError(`Duplicate ${label} ID`);
  return byId;
}

export async function appendPlan(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  kind: PlanningKind,
  externalKey: string,
  previous?: PlanRow,
  extra?: { acceptedAt?: Date; version?: number },
  isDeleted = false,
): Promise<PlanRow> {
  const [plan] = await tx
    .insert(planRecord)
    .values({
      householdId,
      planKind: kind,
      externalKey,
      logicalId: previous?.logicalId ?? crypto.randomUUID(),
      version: extra?.version ?? (previous?.version ?? 0) + 1,
      acceptedAt: extra?.acceptedAt,
      supersedesPlanId: previous?.id,
      createdByUserId: actorUserId,
      isDeleted,
    })
    .returning();
  if (!plan) throw new Error("Planning version creation failed");
  return plan;
}

export function equalRecords(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function saveChangedPlans<T extends WithId>(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  kind: Exclude<PlanningKind, "emergency_fund" | "spending_baseline">,
  rows: PlanRow[],
  current: T[],
  desired: T[],
  save: (key: PlanKey, record: T) => Promise<void>,
  acceptedAt?: (record: T) => Date,
) {
  const currentById = new Map(current.map((record) => [record.id, record]));
  const desiredById = new Map(desired.map((record) => [record.id, record]));
  const latestById = new Map(rows.map((row) => [storedId(row), row]));
  for (const record of desired) {
    if (equalRecords(record, currentById.get(record.id))) continue;
    const version = await appendPlan(
      tx,
      householdId,
      actorUserId,
      kind,
      record.id,
      latestById.get(record.id),
      { acceptedAt: acceptedAt?.(record) },
    );
    await save({ householdId, planId: version.id }, record);
  }
  for (const { id } of current) {
    if (!desiredById.has(id)) {
      await appendPlan(tx, householdId, actorUserId, kind, id, latestById.get(id), undefined, true);
    }
  }
}

export function riskColumns(mix?: RiskMix) {
  return { riskStocks: mix?.stocks, riskCash: mix?.cash, riskCashRate: mix?.cashRate };
}
export function readMix(row: {riskStocks:number|null; riskCash:number|null; riskCashRate:number|null}) {
  return row.riskStocks == null ? undefined : { stocks:row.riskStocks, cash:row.riskCash, cashRate:row.riskCashRate };
}
