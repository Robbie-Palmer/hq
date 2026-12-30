import { and, eq, isNull } from "drizzle-orm";
import {
  ForecastAssumptionSetSchema,
  SpendingBaselineSchema,
  type ForecastAssumption,
  type ForecastAssumptionSet,
  type SpendingBaseline,
} from "personal-finance-contracts/forecast-inputs";
import { OwnershipSchema, type Ownership } from "personal-finance-contracts/ownership";
import { FinanceValidationError, type FinanceCommandDatabase } from "./finance-repository";
import {
  forecastAssumption,
  forecastAssumptionOwner,
  forecastAssumptionSetPlan,
  spendingBaselineOwner,
  spendingBaselinePlan,
} from "./planning-schema";
import {
  allById,
  appendPlan,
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
import { financialAccount, financialEntity } from "./project-schema";

type OwnerShare = { memberId: string | null; share: number };

export function ownershipFromRows(rows: OwnerShare[] = []): Ownership {
  const [first] = rows;
  return OwnershipSchema.parse(
    rows.length === 1 && first?.share === 1
      ? { kind: "personal", memberId: first.memberId }
      : { kind: "shared", shares: rows },
  );
}

function assumptionKey(planId: string, assumptionId: string) {
  return `${planId}:${assumptionId}`;
}

export function ownershipRows(ownership: Ownership, people: Map<string | null, string>) {
  const shares =
    ownership.kind === "personal" ? [{ memberId: ownership.memberId, share: 1 }] : ownership.shares;
  return shares.map(({ memberId, share }, ordinal) => {
    const entityId = people.get(memberId);
    if (!entityId) throw new FinanceValidationError("A forecast input owner must be a household member");
    return { entityId, ordinal, share };
  });
}

function householdPeopleJoin(table: typeof forecastAssumptionOwner | typeof spendingBaselineOwner) {
  return and(eq(table.householdId, financialEntity.householdId), eq(table.entityId, financialEntity.id));
}

export async function forecastInputOwners(db: ReadDatabase, householdId: string) {
  const people = await db
    .select({
      id: financialEntity.id,
      externalKey: financialEntity.externalKey,
    })
    .from(financialEntity)
    .where(
      and(
        eq(financialEntity.householdId, householdId),
        eq(financialEntity.kind, "person"),
        isNull(financialEntity.archivedAt),
      ),
    );
  return new Map(people.map(({ id, externalKey }) => [externalKey, id]));
}

function assumptionSource(row: typeof forecastAssumption.$inferSelect) {
  if (row.sourceKind !== "tax-derived") return { kind: row.sourceKind };
  return {
    kind: row.sourceKind,
    taxYear: row.taxYear,
    calculationVersion: row.calculationVersion,
    ruleDatasetVersion: row.ruleDatasetVersion,
  };
}

export async function readForecastAssumptionSets(
  db: ReadDatabase,
  householdId: string,
  versions: PlanRow[],
): Promise<ForecastAssumptionSet[]> {
  if (versions.length === 0) return [];
  const ids = versions.map(({ id }) => id);
  const [sets, assumptions, owners] = await Promise.all([
    db
      .select()
      .from(forecastAssumptionSetPlan)
      .where(planScope(forecastAssumptionSetPlan, householdId, ids)),
    db
      .select({ row: forecastAssumption, accountId: financialAccount.externalKey })
      .from(forecastAssumption)
      .leftJoin(
        financialAccount,
        and(
          eq(financialAccount.householdId, forecastAssumption.householdId),
          eq(financialAccount.id, forecastAssumption.accountId),
        ),
      )
      .where(planScope(forecastAssumption, householdId, ids))
      .orderBy(forecastAssumption.ordinal),
    db
      .select({
        planId: forecastAssumptionOwner.planId,
        assumptionId: forecastAssumptionOwner.assumptionId,
        memberId: financialEntity.externalKey,
        share: forecastAssumptionOwner.share,
      })
      .from(forecastAssumptionOwner)
      .innerJoin(financialEntity, householdPeopleJoin(forecastAssumptionOwner))
      .where(planScope(forecastAssumptionOwner, householdId, ids))
      .orderBy(forecastAssumptionOwner.ordinal),
  ]);
  const setByPlan = new Map(sets.map((set) => [set.planId, set]));
  const assumptionsByPlan = groupRows(assumptions, ({ row }) => row.planId);
  const ownersByAssumption = groupRows(owners, ({ planId, assumptionId }) =>
    assumptionKey(planId, assumptionId),
  );
  return versions.map((version) => {
    const set = setByPlan.get(version.id);
    if (!set) throw new Error("Missing forecast assumption set");
    return ForecastAssumptionSetSchema.parse({
      ...set,
      id: storedId(version),
      version: set.setVersion,
      createdAt: version.acceptedAt.toISOString(),
      supersedesId: set.supersedesSetId ?? undefined,
      assumptions: (assumptionsByPlan.get(version.id) ?? []).map(({ row, accountId }) => ({
        ...row,
        accountId: accountId ?? undefined,
        endDate: row.endDate ?? undefined,
        confidence: row.confidence ?? undefined,
        sourceNotes: row.sourceNotes ?? undefined,
        source: assumptionSource(row),
        monthlyChange: {
          minimum: row.minimumChange,
          expected: row.expectedChange,
          maximum: row.maximumChange,
        },
        ownership: ownershipFromRows(ownersByAssumption.get(assumptionKey(row.planId, row.id))),
      })),
    });
  });
}

function validateForecastSeries(sets: ForecastAssumptionSet[]) {
  for (const series of groupRows(sets, ({ seriesId }) => seriesId).values()) {
    const ordered = series.toSorted((left, right) => left.version - right.version);
    for (const [index, set] of ordered.entries()) {
      const previous = ordered[index - 1];
      const latest = index === ordered.length - 1;
      if ((set.status === "active") !== latest || !extendsVersion(set, previous)) {
        throw new FinanceValidationError(
          "Forecast versions must form one history with an active latest version",
        );
      }
    }
  }
}

type SeriesVersion = Pick<ForecastAssumptionSet, "id" | "supersedesId" | "version" | "createdAt">;

function extendsVersion(next: SeriesVersion, previous?: SeriesVersion) {
  if (!previous) return next.supersedesId == null;
  return (
    next.supersedesId === previous.id &&
    next.version === previous.version + 1 &&
    Date.parse(next.createdAt) >= Date.parse(previous.createdAt)
  );
}

function validateForecastEdits(
  current: ForecastAssumptionSet[],
  desired: Map<string, ForecastAssumptionSet>,
) {
  for (const before of current) {
    const after = desired.get(before.id);
    if (!after)
      throw new FinanceValidationError("Previously saved forecast sets must remain in the version history");
    const { assumptions, status, ...identity } = after;
    if (!equalRecords(before, { ...before, ...identity })) {
      throw new FinanceValidationError("A saved forecast set's identity cannot be changed");
    }
    if (
      (before.status === "superseded" || status === "superseded") &&
      !equalRecords(before.assumptions, assumptions)
    ) {
      throw new FinanceValidationError("Superseded forecast assumptions are read-only");
    }
  }
}

function validateForecastAccounts(assumptions: ForecastAssumption[], accounts: Accounts) {
  for (const { accountId, currency } of assumptions) {
    if (accountId == null) continue;
    const account = requirePlanningAccount(accounts, accountId);
    if (account.currency !== currency) {
      throw new FinanceValidationError("A forecast assumption must use the currency of its account");
    }
  }
}

async function writeForecastSet(
  tx: FinanceCommandDatabase,
  key: PlanKey,
  set: ForecastAssumptionSet,
  accounts: Accounts,
  people: Awaited<ReturnType<typeof forecastInputOwners>>,
) {
  await tx.insert(forecastAssumptionSetPlan).values({
    ...key,
    seriesId: set.seriesId,
    name: set.name,
    setVersion: set.version,
    status: set.status,
    supersedesSetId: set.supersedesId,
  });
  await insertPlanningRows(
    tx,
    forecastAssumption,
    set.assumptions.map((assumption, ordinal) => {
      const { accountId, monthlyChange, source, ...other } = assumption;
      return {
        ...key,
        ...other,
        ordinal,
        minimumChange: monthlyChange.minimum,
        expectedChange: monthlyChange.expected,
        maximumChange: monthlyChange.maximum,
        sourceKind: source.kind,
        taxYear: source.kind === "tax-derived" ? source.taxYear : undefined,
        calculationVersion: source.kind === "tax-derived" ? source.calculationVersion : undefined,
        ruleDatasetVersion: source.kind === "tax-derived" ? source.ruleDatasetVersion : undefined,
        accountId: accountId == null ? undefined : requirePlanningAccount(accounts, accountId).id,
      };
    }),
  );
  await insertPlanningRows(
    tx,
    forecastAssumptionOwner,
    set.assumptions.flatMap((assumption) =>
      ownershipRows(assumption.ownership, people).map((owner) => ({
        ...key,
        ...owner,
        assumptionId: assumption.id,
      })),
    ),
  );
}

export async function saveForecastAssumptionSets(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: ForecastAssumptionSet[],
  accounts: Accounts,
  people: Awaited<ReturnType<typeof forecastInputOwners>>,
) {
  const sets = input.map((inputSet) => {
    const set = ForecastAssumptionSetSchema.parse(inputSet);
    return { ...set, createdAt: new Date(set.createdAt).toISOString() };
  });
  const desired = allById(sets, "forecast assumption set");
  const assumptions = sets.flatMap((set) => set.assumptions);
  allById(assumptions, "forecast assumption");
  validateForecastSeries(sets);
  validateForecastAccounts(assumptions, accounts);
  const versions = await planRows(tx, householdId, "forecast_assumption_set");
  const current = await readForecastAssumptionSets(tx, householdId, versions);
  validateForecastEdits(current, desired);
  await saveChangedPlans(
    { tx, householdId, actorUserId },
    "forecast_assumption_set",
    versions,
    current,
    sets,
    (key, set) => writeForecastSet(tx, key, set, accounts, people),
    (set) => new Date(set.createdAt),
  );
}

export async function readSpendingBaselines(
  db: ReadDatabase,
  householdId: string,
  versions: PlanRow[],
): Promise<SpendingBaseline[]> {
  if (versions.length === 0) return [];
  const ids = versions.map(({ id }) => id);
  const [plans, owners] = await Promise.all([
    db
      .select()
      .from(spendingBaselinePlan)
      .where(planScope(spendingBaselinePlan, householdId, ids)),
    db
      .select({
        planId: spendingBaselineOwner.planId,
        memberId: financialEntity.externalKey,
        share: spendingBaselineOwner.share,
      })
      .from(spendingBaselineOwner)
      .innerJoin(financialEntity, householdPeopleJoin(spendingBaselineOwner))
      .where(planScope(spendingBaselineOwner, householdId, ids))
      .orderBy(spendingBaselineOwner.ordinal),
  ]);
  const planById = new Map(plans.map((plan) => [plan.planId, plan]));
  const versionById = new Map(versions.map((version) => [version.id, version]));
  const ownersByPlan = childrenByPlan(owners);
  const superseded = new Set(versions.map(({ supersedesPlanId }) => supersedesPlanId));
  return versions.map((version) => {
    const plan = planById.get(version.id);
    if (!plan) throw new Error("Missing spending baseline");
    return SpendingBaselineSchema.parse({
      ...plan,
      id: storedId(version),
      status: superseded.has(version.id) ? "superseded" : "active",
      version: version.version,
      createdAt: version.acceptedAt.toISOString(),
      supersedesId:
        version.supersedesPlanId == null ? undefined : storedId(versionById.get(version.supersedesPlanId)),
      ownership: ownershipFromRows(ownersByPlan.get(version.id)),
      sourceNotes: plan.sourceNotes ?? undefined,
      source:
        plan.sourceKind === "manual"
          ? { kind: "manual" }
          : { kind: "reconciled", periodStartDate: plan.periodStartDate, periodEndDate: plan.periodEndDate },
    });
  });
}

export async function appendSpendingBaseline(
  tx: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  input: SpendingBaseline,
  people: Awaited<ReturnType<typeof forecastInputOwners>>,
) {
  const baseline = SpendingBaselineSchema.parse(input);
  const acceptedAt = new Date(baseline.createdAt);
  if (baseline.status !== "active" || baseline.effectiveDate > acceptedAt.toISOString().slice(0, 10)) {
    throw new FinanceValidationError("A new spending baseline must be active and effective by its save date");
  }
  const versions = await planRows(tx, householdId, "spending_baseline");
  const current = await readSpendingBaselines(tx, householdId, versions);
  const previous = current.find(
    ({ seriesId, status }) => seriesId === baseline.seriesId && status === "active",
  );
  if (!extendsVersion(baseline, previous) || current.some(({ id }) => id === baseline.id)) {
    throw new FinanceValidationError("A spending baseline must extend the active version of its series");
  }
  const last = previous && versions.find((row) => storedId(row) === previous.id);
  const version = await appendPlan({ tx, householdId, actorUserId }, "spending_baseline", baseline.id, last, {
    acceptedAt,
    version: baseline.version,
  });
  const key = { householdId, planId: version.id };
  const { source } = baseline;
  await tx.insert(spendingBaselinePlan).values({
    ...key,
    ...baseline,
    sourceKind: source.kind,
    periodStartDate: source.kind === "reconciled" ? source.periodStartDate : undefined,
    periodEndDate: source.kind === "reconciled" ? source.periodEndDate : undefined,
  });
  await tx
    .insert(spendingBaselineOwner)
    .values(ownershipRows(baseline.ownership, people).map((owner) => ({ ...key, ...owner })));
}
