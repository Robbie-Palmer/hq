import { PropertyProfileSchema, type PropertyProfile } from "personal-finance-contracts/property";
import { CurrencySchema, type Currency } from "personal-finance-contracts/currency";
import {
  activeRole,
  HouseholdAccessDeniedError,
  IdempotencyKeyConflictError,
  type RevisionCommand,
  runRevisionCommand,
  runImportCommand,
  wholeHouseholdAccess,
} from "./household-command";
export {
  activeRole,
  HouseholdAccessDeniedError,
  HouseholdRevisionConflictError,
  IdempotencyKeyConflictError,
  type HouseholdAccessRole,
  type RevisionCommand,
} from "./household-command";
import { SavedStatePensionSchema, type SavedStatePension } from "personal-finance-contracts/state-pension";
import { recurringFlowDefinitionIssues } from "personal-finance-contracts/recurring-flow-rules";
import { and, inArray, desc, eq, gt, isNull, lte, notExists, sql } from "drizzle-orm";
import { SetHouseholdRelationshipSchema, type SetHouseholdRelationship } from "personal-finance-contracts/household-relationships";
import { alias } from "drizzle-orm/pg-core";
import { insertRows, householdSnapshot, type RuntimeDatabase, type RuntimeTransaction, type RuntimeWriter } from "./connection";
import { futureCashFlowActual, futureCashFlowPlan, futureCashFlowStage } from "./planning-schema";
import { jobMoveFlowLink } from "./scenario-schema";
import {
  propertyProfile, propertyPeriod, accountExpectedReturnPlan,
  accountOwnership,
  accountPlan,
  balanceFact,
  capitalFlowFact,
  commandReceipt,
  factSource,
  financialAccount,
  financialEntity,
  personStatePension,
  financialRecord,
  household,
  householdMembership,
  householdRelationship,
  householdSettingsPlan,
  householdState,
  incomeFact,
  mortgageScheduleEntry,
  mortgageTermsPlan,
  planRecord,
  recurringFlowPlan,
  transferFact,
} from "./project-schema";

export class HouseholdAlreadyExistsError extends Error {
  constructor() {
    super("The household already exists");
    this.name = "HouseholdAlreadyExistsError";
  }
}

export class FinanceResourceNotFoundError extends Error {
  constructor(resource: string) {
    super(`${resource} was not found`);
    this.name = "FinanceResourceNotFoundError";
  }
}

export class FinanceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FinanceValidationError";
  }
}

export type CreateFounderHouseholdCommand = {
  householdId: string;
  idempotencyKey: string;
  name: string;
  operation: "household.create";
  requestSha256: string;
};

export type CreateAccountCommand = {
  accountId: string;
  assetType: typeof accountPlan.$inferInsert.assetType;
  currency: FinanceCurrency;
  expectedAnnualReturn?: number;
  expectedRevision: number;
  idempotencyKey: string;
  propertyProfile?: PropertyProfile | null;
  taxWrapper?: typeof accountPlan.$inferSelect.taxWrapper;
  liquidity: typeof accountPlan.$inferInsert.liquidity;
  linkedAccountId?: string;
  mortgageTerms?: AccountMortgageTerms;
  name: string;
  openedOn: string;
  openingBalance?: number;
  ownership?: AccountOwnerShare[];
  operation: "account.create";
  provider: string;
  requestSha256: string;
};

export type CloseAccountCommand = {
  accountId: string;
  closedOn: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "account.close";
  requestSha256: string;
  transferId: string;
  transferToAccountId?: string;
};

export type UpdateAccountAssumptionsCommand = {
  accountId: string;
  expectedAnnualReturn?: number;
  expectedRevision: number;
  idempotencyKey: string;
  propertyProfile?: PropertyProfile | null;
  taxWrapper?: typeof accountPlan.$inferSelect.taxWrapper;
  liquidity?: typeof accountPlan.$inferInsert.liquidity;
  linkedAccountId?: string | null;
  mortgageTerms?: AccountMortgageTerms;
  operation: "account_assumptions.update";
  ownership?: AccountOwnerShare[];
  requestSha256: string;
  returnChange?: { effectiveFrom: string; rate: number };
};

export type AccountMortgageTerms = {
  firstPaymentDate: string;
  remainingTermMonths: number;
  overpaymentAllowance?: { amount: number; chargeRate: number };
  fees: { date: string; amount: number }[];
  overpayments: { date: string; amount: number }[];
  recordedPayments?: { date: string; amount: number }[];
  termChanges: { date: string; remainingTermMonths: number }[];
};

export type AccountOwnerShare = { memberId: string; share: number };

export type SaveHouseholdPersonCommand = {
  birthMonth?: string | null;
  defaultCashAccountId?: string | null;
  statePension?: SavedStatePension | null;
  memberId: string;
  displayName: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "household_person.create" | "household_person.rename";
  requestSha256: string;
};

export type AccountCommandResult = {
  accountId: string;
  replayed: boolean;
  revision: number;
};

function validateWrapper(asset: CreateAccountCommand["assetType"], wrapper: CreateAccountCommand["taxWrapper"]) {
  if (wrapper != null && ["mortgage", "property", "debt"].includes(asset)) {
    throw new FinanceValidationError("Only financial assets can have a tax wrapper");
  }
}

function validateAccountReturn(rate: number): void {
  const storedRate = Number(rate.toFixed(12));
  if (!Number.isFinite(rate) || storedRate <= -1 || storedRate >= 100_000_000) {
    throw new FinanceValidationError("The annual return is outside the supported range");
  }
}

export type RecordBalanceCommand = {
  accountId: string;
  balance: number;
  date: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "balance.record";
  recordId: string;
  requestSha256: string;
};

export type VoidBalanceCommand = {
  accountId: string;
  date: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "balance.void";
  recordId: string;
  requestSha256: string;
};

export type VoidBalanceHistoryCommand = {
  accountId: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "balance_history.void";
  recordId: string;
  requestSha256: string;
};

export type BalanceCommandResult = {
  recordId: string;
  replayed: boolean;
  revision: number;
};

export type ReplaceBalanceHistoryCommand = {
  balances: Array<{
    accountId: string;
    balance: number;
    date: string;
    recordId: string;
  }>;
  expectedRevision: number;
  idempotencyKey: string;
  importId: string;
  operation: "balance_history.replace" | "balance_history.merge";
  requestSha256: string;
};

export type BalanceHistoryCommandResult = {
  importId: string;
  replayed: boolean;
  revision: number;
};

export type UpdateHouseholdSettingsCommand = {
  baseCurrency: FinanceCurrency;
  expectedAnnualInflation: number;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "household_settings.update";
  requestSha256: string;
  targetIsReal: boolean;
  targetNetWorth: number | null;
  valuationMaxAgeDays: number;
  withdrawalRate: number;
};

export type HouseholdSettingsCommandResult = {
  replayed: boolean;
  revision: number;
  version: number;
};

export type RecordTransferCommand = {
  amount: number;
  conversionProvider?: string;
  date: string;
  expectedRevision: number;
  feeAmount: number;
  fromAccountId?: string;
  idempotencyKey: string;
  operation: "transfer.record";
  receivedAmount?: number;
  requestSha256: string;
  toAccountId?: string;
  transferId: string;
};

export type MaterializeRecurringFlowCommand = RevisionCommand & {
  operation: "transfer.materialize";
  flowId: string;
  transfers: Array<Omit<RecordTransferCommand, keyof RevisionCommand>>;
};

export type TransferCommandResult = {
  replayed: boolean;
  revision: number;
  transferId: string;
};

export type FinanceCurrency = Currency;

export type RecurringFlowConversionCommand = {
  feeAmount?: number;
  provider: string;
  receivedAmount: number;
  receivedCurrency: FinanceCurrency;
};

export type CreateRecurringFlowCommand = {
  amount?: number;
  compensationKind?: typeof recurringFlowPlan.$inferSelect.compensationKind;
  conversion?: RecurringFlowConversionCommand;
  currency: FinanceCurrency;
  endDate?: string;
  expectedRevision: number;
  flowId: string;
  formula?: {
    floor: number;
    kind: "minimumPayment";
    percentOfBalance: number;
  };
  frequency: typeof recurringFlowPlan.$inferInsert.frequency;
  fromAccountId?: string;
  grossAmount?: number;
  idempotencyKey: string;
  name: string;
  operation: "recurring_flow.create";
  requestSha256: string;
  startDate: string;
  toAccountId?: string;
};

export type DeleteRecurringFlowCommand = {
  expectedRevision: number;
  flowId: string;
  idempotencyKey: string;
  operation: "recurring_flow.delete";
  requestSha256: string;
};

export type RecurringFlowCommandResult = {
  flowId: string;
  replayed: boolean;
  revision: number;
  version: number;
};

export type ReplaceIncomeHistoryCommand = {
  memberId?: string;
  mode?: "merge" | "replace";
  expectedRevision: number;
  idempotencyKey: string;
  importId: string;
  income: Array<{
    memberId?: string;
    amount: number;
    currency: FinanceCurrency;
    date: string;
    recordId: string;
  }>;
  operation: "income_history.replace";
  requestSha256: string;
};

export type IncomeHistoryCommandResult = {
  importId: string;
  replayed: boolean;
  revision: number;
};

export type FinanceCapitalFlowKind =
  | "personalSaving"
  | "debtPrincipal"
  | "external";

export type ReplaceCapitalFlowHistoryCommand = {
  expectedRevision: number;
  flows: Array<{
    accountId: string;
    amount: number;
    date: string;
    kind: FinanceCapitalFlowKind;
    recordId: string;
  }>;
  idempotencyKey: string;
  importId: string;
  operation: "capital_flow_history.replace";
  requestSha256: string;
};

export type CapitalFlowHistoryCommandResult = {
  importId: string;
  replayed: boolean;
  revision: number;
};

const defaultHouseholdSettings = {
  baseCurrency: "GBP" as const,
  expectedAnnualInflation: 0.025,
  targetIsReal: false,
  targetNetWorth: null,
  valuationMaxAgeDays: 7,
  version: 0,
  withdrawalRate: 0.04,
};

function financeCurrency(value: string): FinanceCurrency {
  const result = CurrencySchema.safeParse(value);
  if (result.success) return result.data;
  throw new Error("Stored finance currency is invalid");
}

function financeCapitalFlowKind(
  value: typeof capitalFlowFact.$inferSelect.flowKind,
): FinanceCapitalFlowKind {
  if (value === "personal_saving") return "personalSaving";
  if (value === "debt_principal") return "debtPrincipal";
  return "external";
}

function storedCapitalFlowKind(
  value: FinanceCapitalFlowKind,
): typeof capitalFlowFact.$inferInsert.flowKind {
  if (value === "personalSaving") return "personal_saving";
  if (value === "debtPrincipal") return "debt_principal";
  return "external";
}

export type FinanceCommandDatabase = Pick<
  RuntimeDatabase,
  "insert" | "select" | "update"
>;

function assertSha256(value: string): void {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error("A lowercase SHA-256 digest is required");
}

export async function requireHouseholdReadRevision(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
): Promise<number> {
  if (!(await activeRole(db, householdId, actorUserId))) {
    throw new HouseholdAccessDeniedError();
  }
  const [state] = await db.select({ revision: householdState.revision })
    .from(householdState).where(eq(householdState.householdId, householdId)).limit(1);
  if (!state) throw new FinanceResourceNotFoundError("Household state");
  return state.revision;
}

async function insertInitialHouseholdSettings(
  db: Pick<RuntimeDatabase, "insert">,
  householdId: string,
  actorUserId: string,
): Promise<void> {
  const [version] = await db.insert(planRecord).values({
    createdByUserId: actorUserId,
    householdId,
    logicalId: householdId,
    planKind: "household_settings",
    version: 1,
  }).returning({ id: planRecord.id });
  if (!version) throw new Error("Household settings creation failed");
  await db.insert(householdSettingsPlan).values({
    baseCurrency: defaultHouseholdSettings.baseCurrency,
    expectedAnnualInflation: String(
      defaultHouseholdSettings.expectedAnnualInflation,
    ),
    householdId,
    planId: version.id,
    targetIsReal: defaultHouseholdSettings.targetIsReal,
    valuationMaxAgeDays: defaultHouseholdSettings.valuationMaxAgeDays,
    withdrawalRate: String(defaultHouseholdSettings.withdrawalRate),
  });
}

async function insertInitialHouseholdOwner(db: FinanceCommandDatabase, householdId: string, userId: string) {
  await db.insert(householdMembership).values({
    activatedAt: new Date(), householdId, role: "owner", status: "active", userId,
  });
  await db.insert(householdState).values({ householdId });
  await db.insert(financialEntity).values({
    authenticatedUserId: userId, externalKey: "primary", householdId, kind: "person", name: "Me",
  });
  await insertInitialHouseholdSettings(db, householdId, userId);
}

export async function createFounderHousehold(
  db: RuntimeDatabase,
  userId: string,
  name: string,
): Promise<{ householdId: string; revision: number }> {
  if (name.trim().length === 0) throw new Error("Household name is required");
  return db.transaction(async (tx) => {
    const [created] = await tx.insert(household).values({
      createdByUserId: userId,
      name: name.trim(),
    }).returning({ id: household.id });
    if (!created) throw new Error("Household creation failed");
    await insertInitialHouseholdOwner(tx, created.id, userId);
    return { householdId: created.id, revision: 0 };
  });
}

async function loadFounderHouseholdReplay(
  db: Pick<RuntimeDatabase, "select">,
  actorUserId: string,
  command: CreateFounderHouseholdCommand,
): Promise<{ householdId: string; replayed: true; revision: number } | null> {
  const [receipt] = await db.select().from(commandReceipt).where(and(
    eq(commandReceipt.householdId, command.householdId),
    eq(commandReceipt.idempotencyKey, command.idempotencyKey),
  )).limit(1);
  if (!receipt) return null;
  const matches = receipt.actorUserId === actorUserId
    && receipt.operation === command.operation
    && receipt.requestSha256 === command.requestSha256;
  if (!matches) throw new IdempotencyKeyConflictError();
  if (
    receipt.status !== "completed"
    || receipt.resultResourceId !== command.householdId.toLowerCase()
    || receipt.resultRevision == null
  ) {
    throw new Error("The household command is already in progress");
  }
  return {
    householdId: receipt.resultResourceId,
    replayed: true,
    revision: receipt.resultRevision,
  };
}

export async function createFounderHouseholdCommand(
  db: RuntimeDatabase,
  actorUserId: string,
  command: CreateFounderHouseholdCommand,
): Promise<{ householdId: string; replayed: boolean; revision: number }> {
  assertSha256(command.requestSha256);
  if (command.name.trim().length === 0) throw new Error("Household name is required");
  return db.transaction(async (tx) => {
    const replay = await loadFounderHouseholdReplay(tx, actorUserId, command);
    if (replay) return replay;
    const [created] = await tx.insert(household).values({
      createdByUserId: actorUserId,
      id: command.householdId,
      name: command.name.trim(),
    }).onConflictDoNothing().returning({ id: household.id });
    if (!created) {
      const concurrentReplay = await loadFounderHouseholdReplay(
        tx,
        actorUserId,
        command,
      );
      if (concurrentReplay) return concurrentReplay;
      throw new HouseholdAlreadyExistsError();
    }
    await insertInitialHouseholdOwner(tx, created.id, actorUserId);
    await tx.insert(commandReceipt).values({
      actorUserId,
      completedAt: new Date(),
      expiresAt: sql`now() + interval '30 days'`,
      householdId: created.id,
      idempotencyKey: command.idempotencyKey,
      operation: command.operation,
      requestSha256: command.requestSha256,
      responseStatus: 201,
      resultResourceId: created.id,
      resultResourceType: "household",
      resultRevision: 0,
      status: "completed",
    });
    return { householdId: created.id, replayed: false, revision: 0 };
  });
}

export async function listAuthorizedHouseholds(
  db: RuntimeDatabase,
  userId: string,
) {
  return db
    .select({
      householdId: household.id,
      name: household.name,
      revision: householdState.revision,
      role: householdMembership.role,
    })
    .from(householdMembership)
    .innerJoin(household, eq(household.id, householdMembership.householdId))
    .innerJoin(householdState, eq(householdState.householdId, household.id))
    .where(and(
      wholeHouseholdAccess(userId),
    ));
}

export async function loadHouseholdAccounts(
  db: RuntimeDatabase,
  householdId: string,
  userId: string,
) {
  return db.transaction(
    (tx) => readHouseholdAccounts(tx, householdId, userId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function readHouseholdAccounts(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  userId: string,
) {
  const role = await activeRole(db, householdId, userId);
  if (!role) throw new HouseholdAccessDeniedError();
  const successor = alias(planRecord, "successor_plan_record");
  const linkedAccount = alias(financialAccount, "linked_financial_account");
  const accounts = await db
    .select({
      accountId: financialAccount.externalKey,
      assetType: accountPlan.assetType,
      closedOn: accountPlan.closedOn,
      currency: accountPlan.currency,
      expectedAnnualReturn: accountPlan.expectedAnnualReturn,
      planId: accountPlan.planId,
      taxWrapper: accountPlan.taxWrapper,
      liquidity: accountPlan.liquidity,
      linkedAccountId: linkedAccount.externalKey,
      name: accountPlan.name,
      openedOn: accountPlan.openedOn,
      provider: accountPlan.provider,
      version: planRecord.version,
    })
    .from(accountPlan)
    .innerJoin(financialAccount, and(
      eq(financialAccount.householdId, accountPlan.householdId),
      eq(financialAccount.id, accountPlan.accountId),
    ))
    .innerJoin(planRecord, and(
      eq(planRecord.householdId, accountPlan.householdId),
      eq(planRecord.id, accountPlan.planId),
    ))
    .leftJoin(linkedAccount, and(
      eq(linkedAccount.householdId, accountPlan.householdId),
      eq(linkedAccount.id, accountPlan.linkedAccountId),
    ))
    .leftJoin(successor, and(
      eq(successor.householdId, planRecord.householdId),
      eq(successor.supersedesPlanId, planRecord.id),
    ))
    .where(and(
      eq(accountPlan.householdId, householdId),
      eq(planRecord.isDeleted, false),
      isNull(successor.id),
    ));
  const [state] = await db.select({ revision: householdState.revision })
    .from(householdState)
    .where(eq(householdState.householdId, householdId))
    .limit(1);
  if (!state) throw new Error("Household state is missing");
  const profiles=await readProfiles(db,householdId,accounts.filter(a=>a.assetType==="property").map(a=>a.planId));
  const changes = await currentAccountReturnChanges(db, householdId);
  const mortgages = await currentMortgageTerms(db, householdId);
  const members = await readHouseholdPeople(db, householdId);
  const ownership = await readAccountOwnership(db, householdId);
  return {
    accounts: accounts.map(({planId,...account}) => ({
      ...account,
      ...(profiles.has(planId) && {propertyProfile:profiles.get(planId)}),
      currency: financeCurrency(account.currency),
      expectedAnnualReturn: Number(account.expectedAnnualReturn),
      expectedReturnChanges: changes.get(account.accountId) ?? [],
      mortgageTerms: mortgages.get(account.accountId),
      ownership: ownership.get(account.accountId),
    })),
    members: members.map(({ defaultCashAccountId, ...member }) => {
      if (!defaultCashAccountId) return member;
      const owners = ownership.get(defaultCashAccountId);
      const owned = ownsCashAccount(owners, member.id);
      return owned && accounts.some((a) => a.accountId === defaultCashAccountId && !a.closedOn)
        ? { ...member, defaultCashAccountId } : member;
    }),
    relationships: await readHouseholdRelationships(db, householdId),
    revision: state.revision,
    role,
  };
}

function profilePension(forecast: typeof personStatePension.$inferSelect | null) {
  return forecast ? { statePension: {
      startDate: forecast.startDate, asOfDate: forecast.asOfDate, annualNet: forecast.annualNet, source: forecast.source,
      ...(forecast.qualifyingYears == null ? {} : { qualifyingYears: forecast.qualifyingYears }),
      ...(forecast.accruedNet == null ? {} : { accruedNet: forecast.accruedNet }),
    } } : {};
}

async function readHouseholdPeople(db: Pick<RuntimeDatabase, "select">, householdId: string) {
  const people = await db.select({
    id: financialEntity.externalKey,
    displayName: financialEntity.name,
    birthMonth: financialEntity.birthMonth,
    defaultCashAccountId: financialAccount.externalKey,
    forecast: personStatePension,
  }).from(financialEntity).leftJoin(personStatePension, and(
    eq(personStatePension.householdId, financialEntity.householdId),
    eq(personStatePension.personId, financialEntity.id),
  )).leftJoin(financialAccount, and(
    eq(financialAccount.householdId, financialEntity.householdId),
    eq(financialAccount.id, financialEntity.defaultCashAccountId),
  )).where(and(
    eq(financialEntity.householdId, householdId),
    eq(financialEntity.kind, "person"),
    isNull(financialEntity.archivedAt),
  )).orderBy(financialEntity.createdAt, financialEntity.externalKey);
  return people.flatMap(({ id, displayName, birthMonth, defaultCashAccountId, forecast }) => id == null ? [] : [{
    id, displayName, ...(birthMonth ? { birthMonth } : {}),
    ...(defaultCashAccountId ? { defaultCashAccountId } : {}),
    ...profilePension(forecast),
  }]);
}

async function readHouseholdRelationships(db: Pick<RuntimeDatabase, "select">, householdId: string) {
  const first = alias(financialEntity, "relationship_first_person");
  const second = alias(financialEntity, "relationship_second_person");
  const rows = await db.select({
    memberId: first.externalKey,
    otherMemberId: second.externalKey,
    kind: householdRelationship.kind,
    plannedKind: householdRelationship.plannedKind,
    plannedFor: householdRelationship.plannedFor,
  }).from(householdRelationship).innerJoin(first, and(
    eq(first.householdId, householdRelationship.householdId),
    eq(first.id, householdRelationship.firstEntityId),
    eq(first.kind, "person"),
    isNull(first.archivedAt),
  )).innerJoin(second, and(
    eq(second.householdId, householdRelationship.householdId),
    eq(second.id, householdRelationship.secondEntityId),
    eq(second.kind, "person"),
    isNull(second.archivedAt),
  )).where(eq(householdRelationship.householdId, householdId))
    .orderBy(first.externalKey, second.externalKey);
  return rows.flatMap(({ memberId, otherMemberId, kind, plannedKind, plannedFor }) =>
    memberId == null || otherMemberId == null ? [] : [{
      memberId, otherMemberId, kind,
      ...(plannedKind && plannedFor ? { plannedChange: { kind: plannedKind, when: plannedFor } } : {}),
    }]
  );
}

function ownsCashAccount(owners: AccountOwnerShare[] | undefined, memberId: string) {
  return owners ? owners.some((o) => o.memberId === memberId && o.share > 0) : memberId === "primary";
}

export async function readAccountOwnership(db: Pick<RuntimeDatabase, "select">, householdId: string) {
  const successor = alias(planRecord, "ownership_successor");
  const rows = await db.select({
    accountId: financialAccount.externalKey,
    memberId: financialEntity.externalKey,
    share: accountOwnership.percentage,
  }).from(accountOwnership)
    .innerJoin(financialAccount, and(
      eq(financialAccount.householdId, accountOwnership.householdId),
      eq(financialAccount.id, accountOwnership.accountId),
    ))
    .innerJoin(financialEntity, and(
      eq(financialEntity.householdId, accountOwnership.householdId),
      eq(financialEntity.id, accountOwnership.entityId),
    ))
    .innerJoin(planRecord, and(
      eq(planRecord.householdId, accountOwnership.householdId),
      eq(planRecord.id, accountOwnership.planId),
      eq(planRecord.planKind, "account_ownership"),
    ))
    .leftJoin(successor, and(
      eq(successor.householdId, planRecord.householdId),
      eq(successor.supersedesPlanId, planRecord.id),
    ))
    .where(and(eq(accountOwnership.householdId, householdId), eq(planRecord.isDeleted, false), isNull(successor.id)))
    .orderBy(financialEntity.externalKey);
  const owners = new Map<string, AccountOwnerShare[]>();
  for (const { accountId, memberId, share } of rows) {
    if (memberId == null) throw new Error("Stored account owner has no member key");
    const shares = owners.get(accountId) ?? [];
    shares.push({ memberId, share: Number(share) });
    owners.set(accountId, shares);
  }
  return owners;
}

async function currentMortgageTerms(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  mortgageAccountId?: string,
) {
  const successor = alias(planRecord, "mortgage_plan_successor");
  const rows = await db.select({
    accountId: financialAccount.externalKey,
    terms: mortgageTermsPlan,
    entry: mortgageScheduleEntry,
  }).from(mortgageTermsPlan)
    .innerJoin(financialAccount, and(
      eq(financialAccount.householdId, mortgageTermsPlan.householdId),
      eq(financialAccount.id, mortgageTermsPlan.accountId),
    ))
    .innerJoin(planRecord, and(
      eq(planRecord.householdId, mortgageTermsPlan.householdId),
      eq(planRecord.id, mortgageTermsPlan.planId),
    ))
    .leftJoin(successor, and(
      eq(successor.householdId, planRecord.householdId),
      eq(successor.supersedesPlanId, planRecord.id),
    ))
    .leftJoin(mortgageScheduleEntry, and(
      eq(mortgageScheduleEntry.householdId, mortgageTermsPlan.householdId),
      eq(mortgageScheduleEntry.planId, mortgageTermsPlan.planId),
    ))
    .where(and(
      eq(mortgageTermsPlan.householdId, householdId),
      mortgageAccountId == null ? undefined : eq(mortgageTermsPlan.accountId, mortgageAccountId),
      eq(planRecord.isDeleted, false),
      isNull(successor.id),
    ))
    .orderBy(mortgageScheduleEntry.ordinal);

  const result = new Map<string, AccountMortgageTerms>();
  for (const { accountId, terms, entry } of rows) {
    const mortgage = result.get(accountId) ?? {
      firstPaymentDate: terms.firstPaymentDate,
      remainingTermMonths: terms.remainingTermMonths,
      overpaymentAllowance: terms.allowanceAmount == null ? undefined : {
        amount: Number(terms.allowanceAmount),
        chargeRate: Number(terms.allowanceChargeRate),
      },
      fees: [],
      overpayments: [],
      termChanges: [],
    };
    if (entry?.amount != null) {
      const payment = { date: entry.effectiveOn, amount: Number(entry.amount) };
      switch (entry.kind) {
        case "fee":
          mortgage.fees.push(payment);
          break;
        case "overpayment":
          mortgage.overpayments.push(payment);
          break;
        case "recorded_payment":
          mortgage.recordedPayments ??= [];
          mortgage.recordedPayments.push(payment);
          break;
      }
    } else if (entry?.remainingTermMonths != null) {
      mortgage.termChanges.push({ date: entry.effectiveOn, remainingTermMonths: entry.remainingTermMonths });
    }
    result.set(accountId, mortgage);
  }
  return result;
}

async function currentAccountReturnChanges(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  const successor = alias(planRecord, "return_plan_successor");
  const rows = await db.select({
    accountId: financialAccount.externalKey,
    date: accountExpectedReturnPlan.effectiveFrom,
    rate: accountExpectedReturnPlan.annualRate,
  }).from(accountExpectedReturnPlan)
    .innerJoin(financialAccount, and(
      eq(financialAccount.householdId, accountExpectedReturnPlan.householdId),
      eq(financialAccount.id, accountExpectedReturnPlan.accountId),
    ))
    .innerJoin(planRecord, and(
      eq(planRecord.householdId, accountExpectedReturnPlan.householdId),
      eq(planRecord.id, accountExpectedReturnPlan.planId),
    ))
    .leftJoin(successor, and(
      eq(successor.householdId, planRecord.householdId),
      eq(successor.supersedesPlanId, planRecord.id),
    ))
    .where(and(
      eq(accountExpectedReturnPlan.householdId, householdId),
      eq(planRecord.isDeleted, false),
      isNull(successor.id),
    ))
    .orderBy(accountExpectedReturnPlan.effectiveFrom);

  const changes = new Map<string, { date: string; rate: number }[]>();
  for (const row of rows) {
    const accountChanges = changes.get(row.accountId) ?? [];
    accountChanges.push({ date: row.date, rate: Number(row.rate) });
    changes.set(row.accountId, accountChanges);
  }
  return changes;
}

function requireExternalKey(key: string | null | undefined) {
  if (!key) throw new Error("The command receipt has no external key");
  return key;
}

async function persistAccount(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: CreateAccountCommand,
): Promise<string> {
  const accountId = crypto.randomUUID();
  const linkedAccountId = await resolveLinkedAccountId(db, householdId, command);
  await db.insert(financialAccount).values({
    externalKey: command.accountId,
    householdId,
    id: accountId,
  });
  const [version] = await db.insert(planRecord).values({
    createdByUserId: actorUserId,
    externalKey: command.accountId,
    householdId,
    logicalId: accountId,
    planKind: "account",
    version: 1,
  }).returning({ id: planRecord.id });
  if (!version) throw new Error("Account plan creation failed");
  await db.insert(accountPlan).values({
    accountId,
    assetType: command.assetType,
    currency: command.currency,
    expectedAnnualReturn: String(command.expectedAnnualReturn ?? 0),
    householdId,
    linkedAccountId,
    taxWrapper: command.taxWrapper,
    liquidity: command.liquidity,
    name: command.name,
    openedOn: command.openedOn,
    planId: version.id,
    provider: command.provider,
  });
  if(command.propertyProfile) await saveProfile(db,householdId,version.id,command,command.propertyProfile);
  if (command.mortgageTerms != null) {
    await persistMortgageTerms(db, householdId, actorUserId, accountId, command.mortgageTerms);
  }
  if (command.ownership != null) {
    await persistAccountOwnership(db, householdId, actorUserId, accountId, command.openedOn, command.ownership);
  }
  if (command.openingBalance != null) {
    await insertManualBalance(db, {
      accountId,
      amount: command.openingBalance,
      currency: command.currency,
      date: command.openedOn,
      householdId,
      userId: actorUserId,
    });
  }
  return accountId;
}

async function resolveLinkedAccountId(
  db: FinanceCommandDatabase,
  householdId: string,
  command: Pick<UpdateAccountAssumptionsCommand, "accountId" | "linkedAccountId">,
): Promise<string | null | undefined> {
  if (command.linkedAccountId == null) return command.linkedAccountId;
  if (command.linkedAccountId === command.accountId) {
    throw new FinanceValidationError("An account cannot be linked to itself");
  }
  const linked = await currentAccount(db, householdId, command.linkedAccountId);
  if (!linked) throw new FinanceResourceNotFoundError("Linked account");
  return linked.accountId;
}

export async function createAccount(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: CreateAccountCommand,
): Promise<AccountCommandResult> {
  assertSha256(command.requestSha256);
  validateWrapper(command.assetType, command.taxWrapper);
  if (command.expectedAnnualReturn != null) validateAccountReturn(command.expectedAnnualReturn);
  if (command.openingBalance != null && !Number.isFinite(command.openingBalance)) {
    throw new FinanceValidationError("Balances must be finite");
  }
  if (command.mortgageTerms != null && command.assetType !== "mortgage") {
    throw new FinanceValidationError("Mortgage terms require a mortgage account");
  }
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "account",
    responseStatus: 201,
    async persist(tx) {
      const id = await persistAccount(tx, householdId, actorUserId, command);
      return { resourceId: id, externalKey: command.accountId };
    },
    result: ({ externalKey }) => ({ accountId: requireExternalKey(externalKey) }),
  });
}

async function currentAccount(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  accountId: string,
) {
  const successor = alias(planRecord, "current_account_successor");
  const [account] = await db.select({
    accountId: financialAccount.id,
    assetType: accountPlan.assetType,
    closedOn: accountPlan.closedOn,
    currency: accountPlan.currency,
    expectedAnnualReturn: accountPlan.expectedAnnualReturn,
    taxWrapper: accountPlan.taxWrapper,
    liquidity: accountPlan.liquidity,
    linkedAccountId: accountPlan.linkedAccountId,
    name: accountPlan.name,
    openedOn: accountPlan.openedOn,
    planId: planRecord.id,
    provider: accountPlan.provider,
    version: planRecord.version,
  }).from(accountPlan).innerJoin(financialAccount, and(
    eq(financialAccount.householdId, accountPlan.householdId),
    eq(financialAccount.id, accountPlan.accountId),
  )).innerJoin(planRecord, and(
    eq(planRecord.householdId, accountPlan.householdId),
    eq(planRecord.id, accountPlan.planId),
  )).leftJoin(successor, and(
    eq(successor.householdId, planRecord.householdId),
    eq(successor.supersedesPlanId, planRecord.id),
  )).where(and(
    eq(accountPlan.householdId, householdId),
    eq(financialAccount.externalKey, accountId),
    eq(planRecord.isDeleted, false),
    isNull(successor.id),
  )).limit(1);
  return account;
}

async function currentBalanceRecordId(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  accountId: string,
  date: string,
): Promise<string | null> {
  const correction = alias(financialRecord, "balance_correction");
  const [record] = await db.select({ id: financialRecord.id })
    .from(financialRecord)
    .innerJoin(balanceFact, and(
      eq(balanceFact.householdId, financialRecord.householdId),
      eq(balanceFact.recordId, financialRecord.id),
    ))
    .leftJoin(correction, and(
      eq(correction.householdId, financialRecord.householdId),
      eq(correction.correctsRecordId, financialRecord.id),
    ))
    .where(and(
      eq(financialRecord.householdId, householdId),
      eq(financialRecord.recordKind, "balance"),
      eq(financialRecord.validFrom, date),
      eq(financialRecord.isVoid, false),
      eq(balanceFact.accountId, accountId),
      isNull(correction.id),
    ))
    .limit(1);
  return record?.id ?? null;
}

export const loadHouseholdBalances = householdSnapshot(readHouseholdBalances);

export async function readHouseholdBalances(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const correction = alias(financialRecord, "listed_balance_correction");
  const balances = await db.select({
    accountId: financialAccount.externalKey,
    balance: balanceFact.balance,
    date: financialRecord.validFrom,
    recordId: financialRecord.id,
  }).from(financialRecord).innerJoin(balanceFact, and(
    eq(balanceFact.householdId, financialRecord.householdId),
    eq(balanceFact.recordId, financialRecord.id),
  )).innerJoin(financialAccount, and(
    eq(financialAccount.householdId, balanceFact.householdId),
    eq(financialAccount.id, balanceFact.accountId),
  )).leftJoin(correction, and(
    eq(correction.householdId, financialRecord.householdId),
    eq(correction.correctsRecordId, financialRecord.id),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    eq(financialRecord.recordKind, "balance"),
    eq(financialRecord.isVoid, false),
    isNull(correction.id),
  ));
  const [state] = await db.select({ revision: householdState.revision })
    .from(householdState)
    .where(eq(householdState.householdId, householdId))
    .limit(1);
  if (!state) throw new Error("Household state is missing");
  return {
    balances: balances.map((balance) => ({
      ...balance,
      balance: Number(balance.balance),
    })),
    revision: state.revision,
    role,
  };
}

function balanceHistoryKey(balance: {
  accountId: string;
  date: string;
}): string {
  return `${balance.accountId}\0${balance.date}`;
}

function validateBalanceHistoryCommand(
  command: ReplaceBalanceHistoryCommand,
): void {
  const keys = new Set<string>();
  const recordIds = new Set<string>();
  for (const balance of command.balances) {
    if (!Number.isFinite(balance.balance)) {
      throw new FinanceValidationError("Balances must be finite");
    }
    const key = balanceHistoryKey(balance);
    if (keys.has(key)) {
      throw new FinanceValidationError(
        "Balance account and date pairs must be unique",
      );
    }
    if (recordIds.has(balance.recordId)) {
      throw new FinanceValidationError("Balance record IDs must be unique");
    }
    keys.add(key);
    recordIds.add(balance.recordId);
  }
}

async function currentBalanceHistoryRows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  accountId?: string,
) {
  const correction = alias(financialRecord, "balance_history_correction");
  return db.select({
    accountId: financialAccount.externalKey,
    balance: balanceFact.balance,
    currency: balanceFact.currency,
    date: financialRecord.validFrom,
    recordId: financialRecord.id,
  }).from(financialRecord).innerJoin(balanceFact, and(
    eq(balanceFact.householdId, financialRecord.householdId),
    eq(balanceFact.recordId, financialRecord.id),
  )).innerJoin(financialAccount, and(
    eq(financialAccount.householdId, balanceFact.householdId),
    eq(financialAccount.id, balanceFact.accountId),
  )).leftJoin(correction, and(
    eq(correction.householdId, financialRecord.householdId),
    eq(correction.correctsRecordId, financialRecord.id),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    eq(financialRecord.recordKind, "balance"),
    eq(financialRecord.isVoid, false),
    isNull(correction.id),
    accountId == null ? undefined : eq(balanceFact.accountId, accountId),
  ));
}

async function resolveBalanceHistoryAccounts(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  command: ReplaceBalanceHistoryCommand,
) {
  const accountIds = [
    ...new Set(command.balances.map((balance) => balance.accountId)),
  ];
  const resolved = await Promise.all(accountIds.map(async (accountId) => ({
    account: await currentAccount(db, householdId, accountId),
    accountId,
  })));
  const accounts = new Map(resolved.map(({ account, accountId }) => [
    accountId,
    account,
  ]));
  for (const balance of command.balances) {
    if (
      accountUnavailableOn(
        balance.accountId,
        accounts.get(balance.accountId),
        balance.date,
      )
    ) {
      throw new FinanceResourceNotFoundError("Account");
    }
  }
  return accounts;
}

function resolvedBalanceHistoryAccount(
  accounts: Awaited<ReturnType<typeof resolveBalanceHistoryAccounts>>,
  externalKey: string,
): NonNullable<CurrentAccount> {
  const account = accounts.get(externalKey);
  if (!account) throw new Error("Validated balance account is missing");
  return account;
}

// Only new facts reach this helper. Unchanged rows and command replays keep
// their original IDs. The revision transaction rolls the entire batch back.
async function insertHistoryRecords(db: FinanceCommandDatabase, rows: (typeof financialRecord.$inferInsert)[]) {
  const message = "Use a fresh recordId for each new or corrected history row";
  for (let offset = 0; offset < rows.length; offset += 1000) {
    const batch = rows.slice(offset, offset + 1000);
    if (batch.some(row => row.id && row.id.toLowerCase() === row.correctsRecordId?.toLowerCase())) {
      throw new FinanceValidationError(message);
    }
    const inserted = await db.insert(financialRecord).values(batch)
      .onConflictDoNothing({ target: [financialRecord.householdId, financialRecord.id] })
      .returning({ id: financialRecord.id });
    if (inserted.length !== batch.length) throw new FinanceValidationError(message);
  }
}

function balanceHistoryChanges(
  householdId: string,
  actorUserId: string,
  sourceId: string,
  current: Awaited<ReturnType<typeof currentBalanceHistoryRows>>,
  balances: ReplaceBalanceHistoryCommand["balances"],
  accounts: Awaited<ReturnType<typeof resolveBalanceHistoryAccounts>>,
  merge = false,
) {
  const incoming = new Map(balances.map((balance) => [
    balanceHistoryKey(balance),
    balance,
  ]));
  const records: Array<typeof financialRecord.$inferInsert> = [];
  const facts: Array<typeof balanceFact.$inferInsert> = [];
  for (const prior of current) {
    const key = balanceHistoryKey(prior);
    const next = incoming.get(key);
    if (merge && next == null) continue;
    incoming.delete(key);
    if (Number(prior.balance) === next?.balance) continue;
    const recordId = next?.recordId ?? crypto.randomUUID();
    records.push({
      correctsRecordId: prior.recordId,
      createdByUserId: actorUserId,
      householdId,
      id: recordId,
      isVoid: next == null,
      recordKind: "balance",
      sourceId,
      validFrom: prior.date,
    });
    if (next != null) {
      const account = resolvedBalanceHistoryAccount(accounts, next.accountId);
      facts.push({
        accountId: account.accountId,
        balance: String(next.balance),
        currency: financeCurrency(account.currency),
        householdId,
        recordId,
      });
    }
  }
  for (const next of incoming.values()) {
    const account = resolvedBalanceHistoryAccount(accounts, next.accountId);
    records.push({
      createdByUserId: actorUserId,
      householdId,
      id: next.recordId,
      recordKind: "balance",
      sourceId,
      validFrom: next.date,
    });
    facts.push({
      accountId: account.accountId,
      balance: String(next.balance),
      currency: financeCurrency(account.currency),
      householdId,
      recordId: next.recordId,
    });
  }
  return { facts, records };
}

async function insertHistorySource(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: { importId: string; requestSha256: string },
  revision: number,
  label: string,
) {
  const [source] = await db.insert(factSource).values({
    contentSha256: command.requestSha256,
    createdByUserId: actorUserId,
    externalKey: command.importId,
    householdId,
    id: command.importId,
    kind: "file_import",
    label,
    sourceRevision: String(revision),
  }).onConflictDoNothing({ target: [factSource.householdId, factSource.id] }).returning({ id: factSource.id });
  if (!source) throw new FinanceValidationError("Use a fresh importId for each new history import");
}

async function persistBalanceHistoryReplacement(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: ReplaceBalanceHistoryCommand,
  revision: number,
  accounts: Awaited<ReturnType<typeof resolveBalanceHistoryAccounts>>,
): Promise<void> {
  await insertHistorySource(db, householdId, actorUserId, command, revision,
    command.operation === "balance_history.merge" ? "Balance history import" : "Balance history replacement");
  const current = await currentBalanceHistoryRows(db, householdId);
  const changes = balanceHistoryChanges(
    householdId,
    actorUserId,
    command.importId,
    current,
    command.balances,
    accounts,
    command.operation === "balance_history.merge",
  );
  await insertHistoryRecords(db, changes.records);
  await insertRows(db, balanceFact, changes.facts);
}

export async function replaceBalanceHistory(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: ReplaceBalanceHistoryCommand,
): Promise<BalanceHistoryCommandResult> {
  assertSha256(command.requestSha256);
  validateBalanceHistoryCommand(command);
  const result = await runImportCommand(
    db, householdId, actorUserId, command, "balance_history_import", 200,
    async (tx, revision) => {
      const accounts = await resolveBalanceHistoryAccounts(tx, householdId, command);
      await persistBalanceHistoryReplacement(tx, householdId, actorUserId, command, revision, accounts);
    },
  );
  return { importId: command.importId, ...result };
}

export async function recordBalance(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: RecordBalanceCommand,
): Promise<BalanceCommandResult> {
  assertSha256(command.requestSha256);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "balance",
    responseStatus: 201,
    async persist(tx) {
      const account = await currentAccount(tx, householdId, command.accountId);
      if (!account || command.date < account.openedOn
          || (account.closedOn != null && command.date > account.closedOn)) {
        throw new FinanceResourceNotFoundError("Account");
      }
      await insertManualBalance(tx, {
        accountId: account.accountId,
        amount: command.balance,
        currency: account.currency,
        date: command.date,
        householdId,
        recordId: command.recordId,
        userId: actorUserId,
      });
      return { resourceId: command.recordId };
    },
    result: ({ resourceId }) => ({ recordId: resourceId }),
  });
}

export async function voidBalance(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: VoidBalanceCommand,
): Promise<BalanceCommandResult> {
  assertSha256(command.requestSha256);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "balance_void",
    responseStatus: 200,
    async persist(tx) {
      const account = await currentAccount(tx, householdId, command.accountId);
      if (!account) throw new FinanceResourceNotFoundError("Account");
      const correctsRecordId = await currentBalanceRecordId(
        tx,
        householdId,
        account.accountId,
        command.date,
      );
      if (correctsRecordId == null) {
        throw new FinanceResourceNotFoundError("Balance");
      }
      const [source] = await tx.insert(factSource).values({
        createdByUserId: actorUserId,
        householdId,
        kind: "manual",
        label: "Balance deletion",
      }).returning({ id: factSource.id });
      if (!source) throw new Error("Balance deletion source creation failed");
      await insertHistoryRecords(tx, [{
        correctsRecordId,
        createdByUserId: actorUserId,
        householdId,
        id: command.recordId,
        isVoid: true,
        recordKind: "balance",
        sourceId: source.id,
        validFrom: command.date,
      }]);
      return { resourceId: command.recordId };
    },
    result: ({ resourceId }) => ({ recordId: resourceId }),
  });
}

export async function voidAccountBalanceHistory(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: VoidBalanceHistoryCommand,
): Promise<BalanceCommandResult> {
  assertSha256(command.requestSha256);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "balance_history_void",
    responseStatus: 200,
    async persist(tx, revision) {
      const account = await currentAccount(tx, householdId, command.accountId);
      if (!account) throw new FinanceResourceNotFoundError("Account");
      const correction = alias(financialRecord, "balance_history_correction");
      const targets = await tx.select({
        recordId: financialRecord.id,
        validFrom: financialRecord.validFrom,
      }).from(financialRecord).innerJoin(balanceFact, and(
        eq(balanceFact.householdId, financialRecord.householdId),
        eq(balanceFact.recordId, financialRecord.id),
      )).leftJoin(correction, and(
        eq(correction.householdId, financialRecord.householdId),
        eq(correction.correctsRecordId, financialRecord.id),
      )).where(and(
        eq(financialRecord.householdId, householdId),
        eq(financialRecord.recordKind, "balance"),
        eq(financialRecord.isVoid, false),
        eq(balanceFact.accountId, account.accountId),
        isNull(correction.id),
      ));
      const [source] = await tx.insert(factSource).values({
        contentSha256: command.requestSha256,
        createdByUserId: actorUserId,
        externalKey: command.recordId,
        householdId,
        id: command.recordId,
        kind: "manual",
        label: "Balance history deletion",
        sourceRevision: String(revision),
      }).onConflictDoNothing({ target: [factSource.householdId, factSource.id] }).returning({ id: factSource.id });
      if (!source) throw new FinanceValidationError("Use a fresh recordId for each balance history deletion");
      if (targets.length > 0) {
        await insertRows(tx, financialRecord, targets.map((target) => ({
          correctsRecordId: target.recordId,
          createdByUserId: actorUserId,
          householdId,
          isVoid: true,
          recordKind: "balance" as const,
          sourceId: source.id,
          validFrom: target.validFrom,
        })));
      }
      return { resourceId: command.recordId };
    },
    result: ({ resourceId }) => ({ recordId: resourceId }),
  });
}

async function currentBalanceAmountAsOf(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  accountId: string,
  date: string,
): Promise<number> {
  const correction = alias(financialRecord, "as_of_balance_correction");
  const [balance] = await db.select({ amount: balanceFact.balance })
    .from(financialRecord)
    .innerJoin(balanceFact, and(
      eq(balanceFact.householdId, financialRecord.householdId),
      eq(balanceFact.recordId, financialRecord.id),
    ))
    .leftJoin(correction, and(
      eq(correction.householdId, financialRecord.householdId),
      eq(correction.correctsRecordId, financialRecord.id),
    ))
    .where(and(
      eq(financialRecord.householdId, householdId),
      eq(financialRecord.recordKind, "balance"),
      lte(financialRecord.validFrom, date),
      eq(financialRecord.isVoid, false),
      eq(balanceFact.accountId, accountId),
      isNull(correction.id),
    ))
    .orderBy(
      desc(financialRecord.validFrom),
      desc(financialRecord.acceptedAt),
    )
    .limit(1);
  return balance == null ? 0 : Number(balance.amount);
}

type BalanceFactInput = {
  accountId: string;
  amount: number;
  currency: typeof balanceFact.$inferInsert.currency;
  date: string;
  householdId: string;
  recordId?: string;
  userId: string;
};

async function insertManualBalance(
  db: FinanceCommandDatabase,
  input: BalanceFactInput,
): Promise<void> {
  const [source] = await db.insert(factSource).values({
    createdByUserId: input.userId,
    householdId: input.householdId,
    kind: "manual",
    label: "Manual balance",
  }).returning({ id: factSource.id });
  if (!source) throw new Error("Balance source creation failed");
  await insertBalanceFact(db, { ...input, sourceId: source.id });
}

async function insertBalanceFact(
  db: FinanceCommandDatabase,
  input: BalanceFactInput & { sourceId: string },
): Promise<void> {
  if (!Number.isFinite(input.amount)) throw new FinanceValidationError("Balance must be finite");
  const correctsRecordId = await currentBalanceRecordId(
    db,
    input.householdId,
    input.accountId,
    input.date,
  );
  const recordId = input.recordId ?? crypto.randomUUID();
  await insertHistoryRecords(db, [{
    correctsRecordId,
    createdByUserId: input.userId,
    householdId: input.householdId,
    id: recordId,
    recordKind: "balance",
    sourceId: input.sourceId,
    validFrom: input.date,
  }]);
  await db.insert(balanceFact).values({
    accountId: input.accountId,
    balance: String(input.amount),
    currency: input.currency,
    householdId: input.householdId,
    recordId,
  });
}

function currentTransfer(db: Pick<RuntimeDatabase, "select">) {
  const correction = alias(financialRecord, "transfer_correction");
  return and(
    eq(financialRecord.recordKind, "transfer"),
    eq(financialRecord.isVoid, false),
    notExists(db.select({ id: correction.id }).from(correction).where(and(
      eq(correction.householdId, financialRecord.householdId),
      eq(correction.correctsRecordId, financialRecord.id),
    ))),
  );
}

export const loadHouseholdTransfers = householdSnapshot(readHouseholdTransfers);

export async function readHouseholdTransfers(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const sourceAccount = alias(financialAccount, "transfer_source_account");
  const destinationAccount = alias(financialAccount, "transfer_destination_account");
  const flowPlan = alias(planRecord, "transfer_recurring_flow");
  const transfers = await db.select({
    amount: transferFact.amount,
    conversionProvider: transferFact.conversionProvider,
    currency: transferFact.currency,
    date: financialRecord.validFrom,
    feeAmount: transferFact.feeAmount,
    fromAccountId: sourceAccount.externalKey,
    flowId: flowPlan.externalKey,
    receivedAmount: transferFact.receivedAmount,
    receivedCurrency: transferFact.receivedCurrency,
    toAccountId: destinationAccount.externalKey,
    transferId: transferFact.externalKey,
  }).from(financialRecord).innerJoin(transferFact, and(
    eq(transferFact.householdId, financialRecord.householdId),
    eq(transferFact.recordId, financialRecord.id),
  )).leftJoin(sourceAccount, and(
    eq(sourceAccount.householdId, transferFact.householdId),
    eq(sourceAccount.id, transferFact.fromAccountId),
  )).leftJoin(destinationAccount, and(
    eq(destinationAccount.householdId, transferFact.householdId),
    eq(destinationAccount.id, transferFact.toAccountId),
  )).leftJoin(flowPlan, and(
    eq(flowPlan.householdId, transferFact.householdId),
    eq(flowPlan.id, transferFact.flowPlanId),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    currentTransfer(db),
  ));
  const [state] = await db.select({ revision: householdState.revision })
    .from(householdState)
    .where(eq(householdState.householdId, householdId))
    .limit(1);
  if (!state) throw new Error("Household state is missing");
  return {
    revision: state.revision,
    role,
    transfers: transfers.map((transfer) => ({
      ...transfer,
      flowId: transfer.flowId ?? undefined,
      amount: Number(transfer.amount),
      currency: financeCurrency(transfer.currency),
      feeAmount: Number(transfer.feeAmount),
      receivedAmount:
        transfer.receivedAmount == null
          ? null
          : Number(transfer.receivedAmount),
      receivedCurrency:
        transfer.receivedCurrency == null
          ? null
          : financeCurrency(transfer.receivedCurrency),
    })),
  };
}

function validateTransferCommand(command: Omit<RecordTransferCommand, keyof RevisionCommand>): void {
  if (command.fromAccountId == null && command.toAccountId == null) {
    throw new FinanceValidationError("A transfer needs an account endpoint");
  }
  if (command.fromAccountId === command.toAccountId) {
    throw new FinanceValidationError("Transfer endpoints must differ");
  }
  if (command.fromAccountId == null && command.feeAmount > 0) {
    throw new FinanceValidationError("A transfer fee requires a source account");
  }
  if (command.amount <= 0 || command.feeAmount < 0) {
    throw new FinanceValidationError("Transfer amounts are invalid");
  }
}

type CurrentAccount = Awaited<ReturnType<typeof currentAccount>>;

function accountUnavailableOn(
  accountId: string | undefined,
  account: CurrentAccount,
  date: string,
): boolean {
  if (accountId == null) return false;
  if (account == null) return true;
  return date < account.openedOn
    || (account.closedOn != null && date > account.closedOn);
}

async function resolveTransferContext(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  command: Omit<RecordTransferCommand, keyof RevisionCommand>,
  findAccount = (key: string) => currentAccount(db, householdId, key),
) {
  const [sourceAccount, destinationAccount] = await Promise.all([
    command.fromAccountId == null
      ? Promise.resolve(undefined)
      : findAccount(command.fromAccountId),
    command.toAccountId == null
      ? Promise.resolve(undefined)
      : findAccount(command.toAccountId),
  ]);
  if (
    accountUnavailableOn(command.fromAccountId, sourceAccount, command.date)
    || accountUnavailableOn(
      command.toAccountId,
      destinationAccount,
      command.date,
    )
  ) {
    throw new FinanceResourceNotFoundError("Account");
  }
  const sourceCurrency = sourceAccount == null
    ? undefined
    : financeCurrency(sourceAccount.currency);
  const destinationCurrency = destinationAccount == null
    ? undefined
    : financeCurrency(destinationAccount.currency);
  const currency = sourceCurrency ?? destinationCurrency;
  if (!currency) throw new FinanceValidationError("Transfer currency is missing");
  const crossCurrency = sourceCurrency != null
    && destinationCurrency != null
    && sourceCurrency !== destinationCurrency;
  if (crossCurrency !== (command.receivedAmount != null)) {
    throw new FinanceValidationError(
      crossCurrency
        ? "A cross-currency transfer needs the received amount"
        : "A received amount only applies to a cross-currency transfer",
    );
  }
  const receivedAmount = command.receivedAmount ?? command.amount;
  if (receivedAmount <= 0) {
    throw new FinanceValidationError("Received amount must be positive");
  }
  return {
    crossCurrency,
    currency,
    destinationAccountId: destinationAccount?.accountId,
    destinationCurrency,
    receivedAmount,
    sourceAccountId: sourceAccount?.accountId,
    sourceCurrency,
  };
}

async function deriveTransferBalance(
  db: FinanceCommandDatabase,
  input: {
    accountId?: string;
    currency?: FinanceCurrency;
    date: string;
    delta: number;
    householdId: string;
    sourceId: string;
    userId: string;
  },
): Promise<void> {
  if (!input.accountId || !input.currency) return;
  const balance = await currentBalanceAmountAsOf(
    db,
    input.householdId,
    input.accountId,
    input.date,
  );
  await insertBalanceFact(db, {
    accountId: input.accountId,
    amount: balance + input.delta,
    currency: input.currency,
    date: input.date,
    householdId: input.householdId,
    sourceId: input.sourceId,
    userId: input.userId,
  });
}

type TransferDetails = Omit<RecordTransferCommand, keyof RevisionCommand>;

function transferFields(
  householdId: string, transfer: TransferDetails,
  context: Awaited<ReturnType<typeof resolveTransferContext>>, recordId: string, flowPlanId?: string,
): typeof transferFact.$inferInsert {
  return {
    amount: String(transfer.amount),
    conversionProvider: transfer.conversionProvider,
    currency: context.currency,
    feeAmount: String(transfer.feeAmount),
    flowPlanId,
    externalKey: transfer.transferId,
    fromAccountId: context.sourceAccountId,
    householdId,
    receivedAmount: context.crossCurrency ? String(context.receivedAmount) : undefined,
    receivedCurrency: context.crossCurrency ? context.destinationCurrency : undefined,
    recordId,
    toAccountId: context.destinationAccountId,
  };
}

async function persistTransferRows(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: Omit<RecordTransferCommand, keyof RevisionCommand>,
  context: Awaited<ReturnType<typeof resolveTransferContext>>,
  flowPlanId?: string,
): Promise<string> {
  const transferRecordId = crypto.randomUUID();
  const [source] = await db.insert(factSource).values({
    createdByUserId: actorUserId,
    householdId,
    kind: "manual",
    label: "Recorded transfer",
  }).returning({ id: factSource.id });
  if (!source) throw new Error("Transfer source creation failed");
  await db.insert(financialRecord).values({
    createdByUserId: actorUserId,
    householdId,
    id: transferRecordId,
    recordKind: "transfer",
    sourceId: source.id,
    validFrom: command.date,
  });
  await db.insert(transferFact).values(transferFields(householdId, command, context, transferRecordId, flowPlanId));
  const [derivedSource] = await db.insert(factSource).values({
    createdByUserId: actorUserId,
    externalKey: command.transferId,
    householdId,
    kind: "derived",
    label: "Balance derived from transfer",
  }).returning({ id: factSource.id });
  if (!derivedSource) throw new Error("Derived balance source creation failed");
  await deriveTransferBalance(db, {
    accountId: context.sourceAccountId,
    currency: context.sourceCurrency,
    date: command.date,
    delta: -command.amount - command.feeAmount,
    householdId,
    sourceId: derivedSource.id,
    userId: actorUserId,
  });
  await deriveTransferBalance(db, {
    accountId: context.destinationAccountId,
    currency: context.destinationCurrency,
    date: command.date,
    delta: context.receivedAmount,
    householdId,
    sourceId: derivedSource.id,
    userId: actorUserId,
  });
  return transferRecordId;
}

export async function recordTransfer(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: RecordTransferCommand,
): Promise<TransferCommandResult> {
  assertSha256(command.requestSha256);
  validateTransferCommand(command);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "transfer",
    responseStatus: 201,
    async persist(tx) {
      const context = await resolveTransferContext(tx, householdId, command);
      const resourceId = await persistTransferRows(tx, householdId, actorUserId, command, context);
      return { resourceId, externalKey: command.transferId };
    },
    result: ({ externalKey }) => ({ transferId: requireExternalKey(externalKey) }),
  });
}

export async function runHouseholdResourceCommand(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: RevisionCommand,
  persist: (tx: RuntimeTransaction) => Promise<void>,
): Promise<{ replayed: boolean; revision: number }> {
  assertSha256(command.requestSha256);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "household",
    responseStatus: 200,
    async persist(tx) {
      await persist(tx);
      return { resourceId: householdId, externalKey: householdId };
    },
    result: () => ({}),
  });
}

async function accountForClosure(
  db: FinanceCommandDatabase,
  householdId: string,
  command: CloseAccountCommand,
) {
  const account = await currentAccount(db, householdId, command.accountId);
  if (!account) throw new FinanceResourceNotFoundError("Account");
  if (account.closedOn != null) throw new FinanceValidationError("The account is already closed");
  await requireNoOutstandingCashFlows(db, householdId, account.accountId);
  if (command.closedOn < account.openedOn) {
    throw new FinanceValidationError("Account close date precedes its open date");
  }
  const laterCorrection = alias(financialRecord, "later_balance_correction");
  const [laterBalance] = await db.select({ id: financialRecord.id })
    .from(financialRecord)
    .innerJoin(balanceFact, and(
      eq(balanceFact.householdId, financialRecord.householdId),
      eq(balanceFact.recordId, financialRecord.id),
    ))
    .leftJoin(laterCorrection, and(
      eq(laterCorrection.householdId, financialRecord.householdId),
      eq(laterCorrection.correctsRecordId, financialRecord.id),
    ))
    .where(and(
      eq(financialRecord.householdId, householdId),
      eq(financialRecord.recordKind, "balance"),
      eq(financialRecord.isVoid, false),
      eq(balanceFact.accountId, account.accountId),
      gt(financialRecord.validFrom, command.closedOn),
      isNull(laterCorrection.id),
    )).limit(1);
  if (laterBalance) {
    throw new FinanceValidationError("The account has balance history after its close date");
  }
  return account;
}

async function persistClosingTransfer(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: CloseAccountCommand,
  account: NonNullable<CurrentAccount>,
  remaining: number,
): Promise<void> {
  if (command.transferToAccountId == null || remaining <= 0) return;
  const destination = await currentAccount(db, householdId, command.transferToAccountId);
  if (accountUnavailableOn(command.transferToAccountId, destination, command.closedOn)) {
    throw new FinanceResourceNotFoundError("Destination account");
  }
  if (destination?.currency !== account.currency) {
    throw new FinanceValidationError("Closing transfers require accounts in the same currency");
  }
  const [transferSource] = await db.insert(factSource).values({
    createdByUserId: actorUserId,
    householdId,
    kind: "manual",
    label: "Account closing transfer",
  }).returning({ id: factSource.id });
  if (!transferSource) throw new Error("Closing transfer source creation failed");
  const transferRecordId = crypto.randomUUID();
  await db.insert(financialRecord).values({
    createdByUserId: actorUserId,
    householdId,
    id: transferRecordId,
    recordKind: "transfer",
    sourceId: transferSource.id,
    validFrom: command.closedOn,
  });
  await db.insert(transferFact).values({
    amount: String(remaining),
    currency: financeCurrency(account.currency),
    externalKey: command.transferId,
    feeAmount: "0",
    fromAccountId: account.accountId,
    householdId,
    recordId: transferRecordId,
    toAccountId: destination.accountId,
  });
  const [derivedSource] = await db.insert(factSource).values({
    createdByUserId: actorUserId,
    externalKey: command.transferId,
    householdId,
    kind: "derived",
    label: "Balance derived from account closing transfer",
  }).returning({ id: factSource.id });
  if (!derivedSource) throw new Error("Closing balance source creation failed");
  await deriveTransferBalance(db, {
    accountId: account.accountId,
    currency: financeCurrency(account.currency),
    date: command.closedOn,
    delta: -remaining,
    householdId,
    sourceId: derivedSource.id,
    userId: actorUserId,
  });
  await deriveTransferBalance(db, {
    accountId: destination.accountId,
    currency: financeCurrency(destination.currency),
    date: command.closedOn,
    delta: remaining,
    householdId,
    sourceId: derivedSource.id,
    userId: actorUserId,
  });
}

async function ensureClosingBalance(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: CloseAccountCommand,
  account: NonNullable<CurrentAccount>,
): Promise<void> {
  const current = await currentBalanceRecordId(db, householdId, account.accountId, command.closedOn);
  if (current != null) return;
  const [source] = await db.insert(factSource).values({
    createdByUserId: actorUserId,
    householdId,
    kind: "derived",
    label: "Account closing balance",
  }).returning({ id: factSource.id });
  if (!source) throw new Error("Closing balance source creation failed");
  await insertBalanceFact(db, {
    accountId: account.accountId,
    amount: 0,
    currency: financeCurrency(account.currency),
    date: command.closedOn,
    householdId,
    sourceId: source.id,
    userId: actorUserId,
  });
}

async function persistAccountPlanVersion(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  accountExternalKey: string,
  account: NonNullable<CurrentAccount>,
  changes: Pick<Partial<typeof accountPlan.$inferInsert>, "closedOn" | "expectedAnnualReturn" | "liquidity" | "taxWrapper" | "linkedAccountId">,
  profile?:PropertyProfile|null,
): Promise<void> {
  const [version] = await db.insert(planRecord).values({
    createdByUserId: actorUserId,
    externalKey: accountExternalKey,
    householdId,
    logicalId: account.accountId,
    planKind: "account",
    supersedesPlanId: account.planId,
    version: account.version + 1,
  }).returning({ id: planRecord.id });
  if (!version) throw new Error("Account plan version creation failed");
  await db.insert(accountPlan).values({
    accountId: account.accountId,
    assetType: account.assetType,
    closedOn: account.closedOn,
    currency: account.currency,
    expectedAnnualReturn: account.expectedAnnualReturn,
    householdId,
    linkedAccountId: account.linkedAccountId,
    taxWrapper: account.taxWrapper,
    liquidity: account.liquidity,
    name: account.name,
    openedOn: account.openedOn,
    planId: version.id,
    provider: account.provider,
    ...changes,
  });
  if (account.assetType==="property" || profile) {
    const previous = (await readProfiles(db, householdId, [account.planId])).get(account.planId);
    const data = profile === undefined ? previous : profile;
    if (data) await saveProfile(db, householdId, version.id, account, data, previous);
  }
}

async function readProfiles(db: Pick<RuntimeDatabase, "select">, householdId: string, ids: string[]) {
  const profiles = new Map<string, PropertyProfile>();
  if (!ids.length) return profiles;
  const receipt = alias(financialAccount, "rent_receipt");
  const expense = alias(financialAccount, "rent_expense");
  const p = propertyProfile,
    h = propertyPeriod;
  const rows = await db
    .select({ profile: p, period: h, receiptId: receipt.externalKey, expenseId: expense.externalKey })
    .from(p)
    .innerJoin(h, and(eq(h.householdId, p.householdId), eq(h.planId, p.planId)))
    .leftJoin(receipt, and(eq(receipt.householdId, p.householdId), eq(receipt.id, p.receiptId)))
    .leftJoin(expense, and(eq(expense.householdId, p.householdId), eq(expense.id, p.expenseId)))
    .where(and(eq(p.householdId, householdId), inArray(p.planId, ids)))
    .orderBy(h.date);
  for (const { profile, period, receiptId, expenseId } of rows) {
    const { planId, country, region, purchasePrice, allowableCosts } = profile;
    const { date, use, rent, vacancy, management, repairs, insurance } = period;
    const previous = profiles.get(planId);
    const entry = {
      date,
      use: use as PropertyProfile["history"][number]["use"],
      rent,
      vacancy,
      management,
      repairs,
      insurance,
    };
    if (previous) previous.history.push(entry);
    else
      profiles.set(planId, {
        country,
        region,
        purchasePrice,
        allowableCosts,
        receiptId: receiptId ?? undefined,
        expenseId: expenseId ?? undefined,
        history: [entry],
      });
  }
  return profiles;
}
async function saveProfile(
  db: FinanceCommandDatabase,
  householdId: string,
  planId: string,
  account: { assetType: string; currency: string },
  input: PropertyProfile,
  previous?: PropertyProfile,
) {
  const parsed = PropertyProfileSchema.safeParse(input);
  if (!parsed.success || account.assetType !== "property")
    throw new FinanceValidationError("Check the property details and dates.");
  async function cashId(id?: string, priorId?: string) {
    if (!id) return null;
    const cash = await currentAccount(db, householdId, id);
    if (cash?.assetType !== "cash" || (cash.closedOn && id !== priorId) || cash.currency !== account.currency)
      throw new FinanceValidationError("Choose open cash accounts in the property currency.");
    return cash.accountId;
  }
  const { history, receiptId, expenseId, ...profile } = parsed.data;
  await db
    .insert(propertyProfile)
    .values({
      ...profile,
      planId,
      householdId,
      receiptId: await cashId(receiptId, previous?.receiptId),
      expenseId: await cashId(expenseId, previous?.expenseId),
    });
  await db.insert(propertyPeriod).values(history.map((h) => ({ ...h, planId, householdId })));
}

async function persistAccountReturnChange(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  accountId: string,
  change: NonNullable<UpdateAccountAssumptionsCommand["returnChange"]>,
) {
  const planId = await appendAccountAssumptionPlan(
    db, householdId, actorUserId, "account_expected_return", `${accountId}:${change.effectiveFrom}`,
  );
  await db.insert(accountExpectedReturnPlan).values({
    accountId,
    annualRate: String(change.rate),
    effectiveFrom: change.effectiveFrom,
    householdId,
    planId,
  });
}

async function appendAccountAssumptionPlan(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  planKind: "account_expected_return" | "mortgage_terms" | "account_ownership",
  externalKey: string,
): Promise<string> {
  const [previous] = await db.select({
    id: planRecord.id,
    logicalId: planRecord.logicalId,
    version: planRecord.version,
  }).from(planRecord).where(and(
    eq(planRecord.householdId, householdId),
    eq(planRecord.planKind, planKind),
    eq(planRecord.externalKey, externalKey),
  )).orderBy(desc(planRecord.version)).limit(1);

  const [version] = await db.insert(planRecord).values({
    createdByUserId: actorUserId,
    externalKey,
    householdId,
    logicalId: previous?.logicalId ?? crypto.randomUUID(),
    planKind,
    supersedesPlanId: previous?.id,
    version: (previous?.version ?? 0) + 1,
  }).returning({ id: planRecord.id });
  if (!version) throw new Error("Account assumption version creation failed");
  return version.id;
}

async function persistMortgageTerms(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  accountId: string,
  terms: AccountMortgageTerms,
) {
  const recordedPayments = terms.recordedPayments ??
    (await currentMortgageTerms(db, householdId, accountId)).values().next().value?.recordedPayments;
  const planId = await appendAccountAssumptionPlan(db, householdId, actorUserId, "mortgage_terms", accountId);
  const { overpaymentAllowance } = terms;
  await db.insert(mortgageTermsPlan).values({
    accountId,
    allowanceAmount: overpaymentAllowance == null ? null : String(overpaymentAllowance.amount),
    allowanceChargeRate: overpaymentAllowance == null ? null : String(overpaymentAllowance.chargeRate),
    firstPaymentDate: terms.firstPaymentDate,
    householdId,
    planId,
    remainingTermMonths: terms.remainingTermMonths,
  });
  const schedule: Array<typeof mortgageScheduleEntry.$inferInsert> = [
    ...terms.fees.map(({ date, amount }, ordinal) => ({
      amount: String(amount), effectiveOn: date, householdId, kind: "fee" as const, ordinal, planId,
    })),
    ...terms.overpayments.map(({ date, amount }, ordinal) => ({
      amount: String(amount), effectiveOn: date, householdId, kind: "overpayment" as const, ordinal, planId,
    })),
    ...(recordedPayments ?? []).map(({ date, amount }, ordinal) => ({
      amount: String(amount), effectiveOn: date, householdId, kind: "recorded_payment" as const, ordinal, planId,
    })),
    ...terms.termChanges.map(({ date, remainingTermMonths }, ordinal) => ({
      effectiveOn: date, householdId, kind: "term_change" as const, ordinal, planId, remainingTermMonths,
    })),
  ];
  if (schedule.length > 0) await db.insert(mortgageScheduleEntry).values(schedule);
}

async function updateAccountPlanAssumptions(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  account: NonNullable<CurrentAccount>,
  command: UpdateAccountAssumptionsCommand,
) {
  if (command.liquidity === "illiquid" && account.liquidity !== "illiquid") {
    await requireNoOutstandingCashFlows(db, householdId, account.accountId);
  }
  const resolvedLink = await resolveLinkedAccountId(db, householdId, command);
  await persistAccountPlanVersion(db, householdId, actorUserId, command.accountId, account, {
    expectedAnnualReturn: command.expectedAnnualReturn == null
      ? account.expectedAnnualReturn
      : String(command.expectedAnnualReturn),
    taxWrapper: command.taxWrapper === undefined ? account.taxWrapper : command.taxWrapper,
    liquidity: command.liquidity ?? account.liquidity,
    linkedAccountId: resolvedLink === undefined ? account.linkedAccountId : resolvedLink,
  },command.propertyProfile);
}

async function requireNoOutstandingCashFlows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  accountId: string,
) {
  const successor = alias(planRecord, "outstanding_cash_flow_successor");
  const [stage] = await db.select({ id: futureCashFlowStage.id })
    .from(futureCashFlowStage)
    .innerJoin(futureCashFlowPlan, and(
      eq(futureCashFlowPlan.householdId, futureCashFlowStage.householdId),
      eq(futureCashFlowPlan.planId, futureCashFlowStage.planId),
    ))
    .innerJoin(planRecord, and(
      eq(planRecord.householdId, futureCashFlowStage.householdId),
      eq(planRecord.id, futureCashFlowStage.planId),
    ))
    .leftJoin(successor, and(
      eq(successor.householdId, planRecord.householdId),
      eq(successor.supersedesPlanId, planRecord.id),
    ))
    .where(and(
      eq(futureCashFlowStage.householdId, householdId),
      eq(futureCashFlowStage.accountId, accountId),
      eq(planRecord.isDeleted, false),
      isNull(successor.id),
      sql`${futureCashFlowPlan.status} in ('active', 'selected')`,
      sql`${futureCashFlowStage.expectedAmount} > (
        select coalesce(sum(case when ${futureCashFlowActual.direction} in ('payment', 'receipt')
          then ${futureCashFlowActual.amount} else -${futureCashFlowActual.amount} end), 0)
        from ${futureCashFlowActual}
        where ${futureCashFlowActual.householdId} = ${futureCashFlowStage.householdId}
          and ${futureCashFlowActual.planId} = ${futureCashFlowStage.planId}
          and ${futureCashFlowActual.stageId} = ${futureCashFlowStage.id}
      )`,
    )).limit(1);
  if (stage) throw new FinanceValidationError("An outstanding cash flow still uses this account");
}

export async function updateAccountAssumptions(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: UpdateAccountAssumptionsCommand,
): Promise<AccountCommandResult> {
  assertSha256(command.requestSha256);
  const { accountId, expectedAnnualReturn, linkedAccountId, liquidity, mortgageTerms, ownership, returnChange } = command;
  const accountPlanChanged = expectedAnnualReturn != null || linkedAccountId !== undefined || liquidity != null || command.taxWrapper !== undefined || command.propertyProfile !== undefined;
  if (!accountPlanChanged && mortgageTerms == null && returnChange == null && ownership == null) {
    throw new FinanceValidationError("Provide at least one account assumption");
  }
  if (expectedAnnualReturn != null) validateAccountReturn(expectedAnnualReturn);
  if (returnChange != null) validateAccountReturn(returnChange.rate);

  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "account",
    responseStatus: 200,
    async persist(tx) {
      const account = await currentAccount(tx, householdId, accountId);
      if (!account) throw new FinanceResourceNotFoundError("Account");
      if (mortgageTerms != null && account.assetType !== "mortgage") {
        throw new FinanceValidationError("Mortgage terms require a mortgage account");
      }

      validateWrapper(account.assetType, command.taxWrapper);
      if (accountPlanChanged) {
        await updateAccountPlanAssumptions(tx, householdId, actorUserId, account, command);
      }
      if (returnChange != null) {
        await persistAccountReturnChange(tx, householdId, actorUserId, account.accountId, returnChange);
      }
      if (mortgageTerms != null) {
        await persistMortgageTerms(tx, householdId, actorUserId, account.accountId, mortgageTerms);
      }
      if (ownership != null) {
        await persistAccountOwnership(tx, householdId, actorUserId, account.accountId, account.openedOn, ownership);
      }
      return { resourceId: account.accountId, externalKey: command.accountId };
    },
    result: ({ externalKey }) => ({ accountId: requireExternalKey(externalKey) }),
  });
}

async function findHouseholdPerson(db: FinanceCommandDatabase, householdId: string, memberId: string) {
  const [person] = await db.select({ id: financialEntity.id }).from(financialEntity).where(and(
    eq(financialEntity.householdId, householdId),
    eq(financialEntity.externalKey, memberId),
    eq(financialEntity.kind, "person"),
    isNull(financialEntity.archivedAt),
  )).limit(1);
  return person;
}

export function normalizeAccountOwnerShares(shares: AccountOwnerShare[]): AccountOwnerShare[] {
  const scale = 100_000_000;
  if (shares.length === 0 || shares.length > 100 || new Set(shares.map(({ memberId }) => memberId)).size !== shares.length) {
    throw new FinanceValidationError("Specify each owner once and include at least one owner");
  }
  if (shares.some(({ share }) => !Number.isFinite(share) || share < 1 / scale || share > 1)) {
    throw new FinanceValidationError("Each ownership share must be positive and at most 100%");
  }
  const ordered = shares.toSorted((left, right) => left.memberId.localeCompare(right.memberId));
  const units = ordered.map(({ share }) => Math.round(share * scale));
  const remainder = scale - units.reduce((sum, value) => sum + value, 0);
  if (Math.abs(remainder) > 100) throw new FinanceValidationError("Ownership shares must total 100%");
  const largest = units.indexOf(Math.max(...units));
  return ordered.map(({ memberId, share }, index) => ({
    memberId,
    share: (Math.round(share * scale) + (index === largest ? remainder : 0)) / scale,
  }));
}

async function persistAccountOwnership(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  accountId: string,
  openedOn: string,
  shares: AccountOwnerShare[],
) {
  const normalized = normalizeAccountOwnerShares(shares);
  const owners = await Promise.all(normalized.map(async ({ memberId, share }) => {
    const person = await findHouseholdPerson(db, householdId, memberId);
    if (!person) throw new FinanceResourceNotFoundError("Household person");
    return { entityId: person.id, percentage: String(share) };
  }));
  const planId = await appendAccountAssumptionPlan(db, householdId, actorUserId, "account_ownership", accountId);
  await db.insert(accountOwnership).values(owners.map((owner) => ({
    ...owner,
    accountId,
    createdByUserId: actorUserId,
    householdId,
    planId,
    validFrom: openedOn,
  })));
}

async function resolveDefaultCashAccount(
  tx: RuntimeTransaction,
  householdId: string,
  { defaultCashAccountId: key, memberId }: SaveHouseholdPersonCommand,
) {
  if (key == null) return key;
  const account = await currentAccount(tx, householdId, key);
  const owners = (await readAccountOwnership(tx, householdId)).get(key);
  if (!account || account.closedOn || account.assetType !== "cash" || account.currency !== "GBP" ||
    !ownsCashAccount(owners, memberId)) {
    throw new FinanceValidationError("Choose an open GBP cash account owned by this person");
  }
  return account.accountId;
}

async function writeStatePension(tx: RuntimeTransaction, householdId: string, personId: string, forecast: SavedStatePension | null) {
  const table = personStatePension;
  if (forecast === null) {
    await tx.delete(table).where(and(eq(table.householdId, householdId), eq(table.personId, personId)));
    return;
  }
  const result = SavedStatePensionSchema.safeParse(forecast);
  if (!result.success) throw new FinanceValidationError("Check the State Pension forecast");
  const values = {
    ...result.data, qualifyingYears: forecast.qualifyingYears ?? null, accruedNet: forecast.accruedNet ?? null,
  };
  await tx.insert(table).values({ householdId, personId, ...values })
    .onConflictDoUpdate({ target: [table.householdId, table.personId], set: values });
}

export async function saveHouseholdPerson(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: SaveHouseholdPersonCommand,
): Promise<{ memberId: string; revision: number; replayed: boolean }> {
  assertSha256(command.requestSha256);
  const { memberId, operation, birthMonth } = command;
  if (birthMonth != null && (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(birthMonth) || birthMonth > new Date().toISOString().slice(0, 7))) {
    throw new FinanceValidationError("Enter a valid birth month in the past or current month");
  }
  const name = command.displayName.trim();
  if (!name || !memberId.trim()) throw new FinanceValidationError("A household person needs a name and ID");
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "household_person",
    responseStatus: operation === "household_person.create" ? 201 : 200,
    async persist(tx) {
      const id = operation === "household_person.create"
        ? await createHouseholdPersonEntity(tx, householdId, memberId, name)
        : await renameHouseholdPersonEntity(tx, householdId, memberId, name);
      if (command.statePension !== undefined) await writeStatePension(tx, householdId, id, command.statePension);
      if (birthMonth !== undefined || command.defaultCashAccountId !== undefined) {
        const defaultCashAccountId = await resolveDefaultCashAccount(tx, householdId, command);
        await tx.update(financialEntity).set({ birthMonth, defaultCashAccountId }).where(and(
          eq(financialEntity.householdId, householdId), eq(financialEntity.id, id),
        ));
      }
      return { resourceId: id, externalKey: memberId };
    },
    result: ({ externalKey }) => ({ memberId: requireExternalKey(externalKey) }),
  });
}

export async function saveHouseholdRelationship(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: RevisionCommand & { operation: "household_relationship.set" } & SetHouseholdRelationship,
) {
  const parsed = SetHouseholdRelationshipSchema.safeParse(command);
  if (!parsed.success)
    throw new FinanceValidationError("Check the relationship and proposed change.");
  command = { ...command, ...parsed.data };
  if (command.memberId === command.otherMemberId) {
    throw new FinanceValidationError("Choose two different household members");
  }
  return runHouseholdResourceCommand(db, householdId, actorUserId, command, async (tx) => {
    const first = await findHouseholdPerson(tx, householdId, command.memberId);
    const second = await findHouseholdPerson(tx, householdId, command.otherMemberId);
    if (!first || !second) throw new FinanceResourceNotFoundError("Household person");
    const [firstEntityId, secondEntityId] = first.id < second.id ? [first.id, second.id] : [second.id, first.id];
    if (command.kind == null) {
      await tx.delete(householdRelationship).where(and(
        eq(householdRelationship.householdId, householdId),
        eq(householdRelationship.firstEntityId, firstEntityId),
        eq(householdRelationship.secondEntityId, secondEntityId),
      ));
      return;
    }
    const plan = {
      plannedKind: command.plannedChange?.kind ?? null,
      plannedFor: command.plannedChange?.when ?? null,
    };
    await tx.insert(householdRelationship).values({
      householdId, firstEntityId, secondEntityId, kind: command.kind, ...plan,
    }).onConflictDoUpdate({
      target: [householdRelationship.householdId, householdRelationship.firstEntityId, householdRelationship.secondEntityId],
      set: {
        kind: command.kind,
        // Old clients omit the plan. Retain it only while it is still in the future.
        ...(command.plannedChange === undefined ? {
          plannedFor: sql`case when ${householdRelationship.plannedKind} = ${command.kind} then null else ${householdRelationship.plannedFor} end`,
          plannedKind: sql`nullif(${householdRelationship.plannedKind}, ${command.kind})`,
        } : plan),
      },
    });
  });
}

async function createHouseholdPersonEntity(db: FinanceCommandDatabase, householdId: string, memberId: string, name: string) {
  const [person] = await db.insert(financialEntity).values({
    externalKey: memberId, householdId, kind: "person", name,
  }).onConflictDoNothing().returning({ id: financialEntity.id });
  if (!person) throw new FinanceValidationError("That household person ID is already in use");
  return person.id;
}

async function renameHouseholdPersonEntity(db: FinanceCommandDatabase, householdId: string, memberId: string, name: string) {
  const person = await findHouseholdPerson(db, householdId, memberId);
  if (!person) throw new FinanceResourceNotFoundError("Household person");
  await db.update(financialEntity).set({ name }).where(and(
    eq(financialEntity.householdId, householdId), eq(financialEntity.id, person.id),
  ));
  return person.id;
}

export async function closeAccount(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: CloseAccountCommand,
): Promise<AccountCommandResult> {
  assertSha256(command.requestSha256);
  if (command.transferToAccountId === command.accountId) {
    throw new FinanceValidationError("An account cannot transfer to itself");
  }
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "account",
    responseStatus: 200,
    async persist(tx) {
      const account = await accountForClosure(tx, householdId, command);
      const remaining = await currentBalanceAmountAsOf(
        tx,
        householdId,
        account.accountId,
        command.closedOn,
      );
      await persistClosingTransfer(tx, householdId, actorUserId, command, account, remaining);
      await ensureClosingBalance(tx, householdId, actorUserId, command, account);
      await persistAccountPlanVersion(tx, householdId, actorUserId, command.accountId, account, {
        closedOn: command.closedOn,
      });
      return { resourceId: account.accountId, externalKey: command.accountId };
    },
    result: ({ externalKey }) => ({ accountId: requireExternalKey(externalKey) }),
  });
}

async function currentHouseholdSettingsVersion(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  const successor = alias(planRecord, "household_settings_successor");
  const [settings] = await db.select({
    baseCurrency: householdSettingsPlan.baseCurrency,
    expectedAnnualInflation: householdSettingsPlan.expectedAnnualInflation,
    planId: planRecord.id,
    targetIsReal: householdSettingsPlan.targetIsReal,
    targetNetWorth: householdSettingsPlan.targetNetWorth,
    valuationMaxAgeDays: householdSettingsPlan.valuationMaxAgeDays,
    version: planRecord.version,
    withdrawalRate: householdSettingsPlan.withdrawalRate,
  }).from(householdSettingsPlan).innerJoin(planRecord, and(
    eq(planRecord.householdId, householdSettingsPlan.householdId),
    eq(planRecord.id, householdSettingsPlan.planId),
  )).leftJoin(successor, and(
    eq(successor.householdId, planRecord.householdId),
    eq(successor.supersedesPlanId, planRecord.id),
  )).where(and(
    eq(householdSettingsPlan.householdId, householdId),
    eq(planRecord.isDeleted, false),
    isNull(successor.id),
  )).limit(1);
  return settings;
}

function settingsView(
  settings: Awaited<ReturnType<typeof currentHouseholdSettingsVersion>>,
) {
  if (!settings) return defaultHouseholdSettings;
  return {
    baseCurrency: financeCurrency(settings.baseCurrency),
    expectedAnnualInflation: Number(settings.expectedAnnualInflation),
    targetIsReal: settings.targetIsReal,
    targetNetWorth:
      settings.targetNetWorth == null ? null : Number(settings.targetNetWorth),
    valuationMaxAgeDays: settings.valuationMaxAgeDays,
    version: settings.version,
    withdrawalRate: Number(settings.withdrawalRate),
  };
}

export const loadHouseholdSettings = householdSnapshot(readHouseholdSettings);

export async function readHouseholdSettings(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const [settings, state] = await Promise.all([
    currentHouseholdSettingsVersion(db, householdId),
    db.select({ revision: householdState.revision })
      .from(householdState)
      .where(eq(householdState.householdId, householdId))
      .limit(1)
      .then(([value]) => value),
  ]);
  if (!state) throw new Error("Household state is missing");
  return { revision: state.revision, role, settings: settingsView(settings) };
}

// Replays must use the version originally saved, even after subsequent edits.
async function recordedPlanVersion(
  tx: RuntimeTransaction,
  householdId: string,
  resource: { resourceId: string; version?: number },
) {
  if (resource.version != null) return resource.version;
  const [recorded] = await tx.select({ version: planRecord.version }).from(planRecord)
    .where(and(eq(planRecord.householdId, householdId), eq(planRecord.id, resource.resourceId)))
    .limit(1);
  if (!recorded) throw new Error("Recorded plan is missing");
  return recorded.version;
}

export async function updateHouseholdSettings(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: UpdateHouseholdSettingsCommand,
): Promise<HouseholdSettingsCommandResult> {
  assertSha256(command.requestSha256);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "household_settings",
    responseStatus: 200,
    async persist(tx) {
      const prior = await currentHouseholdSettingsVersion(tx, householdId);
      const version = (prior?.version ?? 0) + 1;
      const [created] = await tx.insert(planRecord).values({
        createdByUserId: actorUserId,
        householdId,
        logicalId: householdId,
        planKind: "household_settings",
        supersedesPlanId: prior?.planId,
        version,
      }).returning({ id: planRecord.id });
      if (!created) throw new Error("Household settings update failed");
      await tx.insert(householdSettingsPlan).values({
        baseCurrency: command.baseCurrency,
        expectedAnnualInflation: String(command.expectedAnnualInflation),
        householdId,
        planId: created.id,
        targetIsReal: command.targetIsReal,
        targetNetWorth:
          command.targetNetWorth == null ? null : String(command.targetNetWorth),
        valuationMaxAgeDays: command.valuationMaxAgeDays,
        withdrawalRate: String(command.withdrawalRate),
      });
      return { resourceId: created.id, version };
    },
    result: async (resource, tx) => ({ version: await recordedPlanVersion(tx, householdId, resource) }),
  });
}

function recurringFlowView(row: {
  amount: string | null;
  compensationKind: CreateRecurringFlowCommand["compensationKind"];
  conversionFeeAmount: string | null;
  conversionProvider: string | null;
  currency: string;
  endDate: string | null;
  flowId: string;
  formulaFloor: string | null;
  formulaPercent: string | null;
  frequency: CreateRecurringFlowCommand["frequency"];
  fromAccountId: string | null;
  grossAmount: string | null;
  name: string;
  receivedAmount: string | null;
  receivedCurrency: string | null;
  startDate: string;
  toAccountId: string | null;
  version: number;
}) {
  const currency = financeCurrency(row.currency);
  const conversion = row.receivedAmount == null
    ? undefined
    : {
        ...(row.conversionFeeAmount == null
          ? {}
          : {
              fee: {
                amount: Number(row.conversionFeeAmount),
                currency,
              },
            }),
        provider: row.conversionProvider ?? "Currency conversion",
        received: {
          amount: Number(row.receivedAmount),
          currency: financeCurrency(row.receivedCurrency ?? ""),
        },
      };
  const formula = row.formulaPercent == null
    ? undefined
    : {
        floor: Number(row.formulaFloor),
        kind: "minimumPayment" as const,
        percentOfBalance: Number(row.formulaPercent),
      };
  return {
    ...(row.amount == null ? {} : { amount: Number(row.amount) }),
    ...(row.compensationKind == null
      ? {}
      : { compensationKind: row.compensationKind }),
    ...(conversion == null ? {} : { conversion }),
    currency,
    ...(row.endDate == null ? {} : { endDate: row.endDate }),
    flowId: row.flowId,
    ...(formula == null ? {} : { formula }),
    frequency: row.frequency,
    ...(row.fromAccountId == null
      ? {}
      : { fromAccountId: row.fromAccountId }),
    ...(row.grossAmount == null
      ? {}
      : { grossAmount: Number(row.grossAmount) }),
    name: row.name,
    startDate: row.startDate,
    ...(row.toAccountId == null ? {} : { toAccountId: row.toAccountId }),
    version: row.version,
  };
}

export const loadHouseholdRecurringFlows = householdSnapshot(readHouseholdRecurringFlows);

export async function readHouseholdRecurringFlows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const successor = alias(planRecord, "recurring_flow_successor");
  const sourceAccount = alias(financialAccount, "recurring_flow_source_account");
  const destinationAccount = alias(financialAccount, "recurring_flow_destination_account");
  const rows = await db.select({
    amount: recurringFlowPlan.amount,
    compensationKind: recurringFlowPlan.compensationKind,
    conversionFeeAmount: recurringFlowPlan.conversionFeeAmount,
    conversionProvider: recurringFlowPlan.conversionProvider,
    currency: recurringFlowPlan.currency,
    endDate: recurringFlowPlan.endOn,
    flowId: sql<string>`${planRecord.externalKey}`,
    formulaFloor: recurringFlowPlan.formulaFloor,
    formulaPercent: recurringFlowPlan.formulaPercent,
    frequency: recurringFlowPlan.frequency,
    fromAccountId: sourceAccount.externalKey,
    grossAmount: recurringFlowPlan.grossAmount,
    name: recurringFlowPlan.name,
    receivedAmount: recurringFlowPlan.receivedAmount,
    receivedCurrency: recurringFlowPlan.receivedCurrency,
    startDate: recurringFlowPlan.startOn,
    toAccountId: destinationAccount.externalKey,
    version: planRecord.version,
  }).from(recurringFlowPlan).innerJoin(planRecord, and(
    eq(planRecord.householdId, recurringFlowPlan.householdId),
    eq(planRecord.id, recurringFlowPlan.planId),
  )).leftJoin(sourceAccount, and(
    eq(sourceAccount.householdId, recurringFlowPlan.householdId),
    eq(sourceAccount.id, recurringFlowPlan.fromAccountId),
  )).leftJoin(destinationAccount, and(
    eq(destinationAccount.householdId, recurringFlowPlan.householdId),
    eq(destinationAccount.id, recurringFlowPlan.toAccountId),
  )).leftJoin(successor, and(
    eq(successor.householdId, planRecord.householdId),
    eq(successor.supersedesPlanId, planRecord.id),
  )).where(and(
    eq(recurringFlowPlan.householdId, householdId),
    sql`${planRecord.externalKey} is not null`,
    eq(planRecord.isDeleted, false),
    isNull(successor.id),
  )).orderBy(recurringFlowPlan.startOn, recurringFlowPlan.name);
  const [state] = await db.select({ revision: householdState.revision })
    .from(householdState)
    .where(eq(householdState.householdId, householdId))
    .limit(1);
  if (!state) throw new Error("Household state is missing");
  return {
    recurringFlows: rows.map(recurringFlowView),
    revision: state.revision,
    role,
  };
}

function validateRecurringFlowAmounts(command: CreateRecurringFlowCommand): void {
  const { amount, conversion, formula, grossAmount } = command;
  if (amount != null && (!Number.isFinite(amount) || amount <= 0)) {
    throw new FinanceValidationError("Recurring flow amount must be positive");
  }
  if (formula != null && (
    !Number.isFinite(formula.percentOfBalance) || formula.percentOfBalance <= 0 ||
    formula.percentOfBalance >= 1 || !Number.isFinite(formula.floor) || formula.floor < 0
  )) {
    throw new FinanceValidationError("The minimum-payment formula is invalid");
  }
  if (grossAmount != null && !Number.isFinite(grossAmount)) {
    throw new FinanceValidationError("Gross amount must be finite");
  }
  if (conversion != null && (
    !Number.isFinite(conversion.receivedAmount) || conversion.receivedAmount <= 0 ||
    conversion.provider.trim().length === 0 ||
    (conversion.feeAmount != null && (!Number.isFinite(conversion.feeAmount) || conversion.feeAmount < 0))
  )) {
    throw new FinanceValidationError("The recurring flow conversion is invalid");
  }
}

function validateRecurringFlowCommand(command: CreateRecurringFlowCommand): void {
  if (command.name.trim().length === 0) {
    throw new FinanceValidationError("A recurring flow needs a name");
  }
  validateRecurringFlowAmounts(command);
  const { conversion } = command;
  const [issue] = recurringFlowDefinitionIssues({
    ...command,
    conversion: conversion == null ? undefined : { received: { currency: conversion.receivedCurrency } },
  });
  if (issue != null) throw new FinanceValidationError(issue);
}

async function resolveRecurringFlowAccounts(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  command: CreateRecurringFlowCommand,
): Promise<{ destinationAccountId?: string; sourceAccountId?: string }> {
  const [source, destination] = await Promise.all([
    command.fromAccountId == null
      ? Promise.resolve(undefined)
      : currentAccount(db, householdId, command.fromAccountId),
    command.toAccountId == null
      ? Promise.resolve(undefined)
      : currentAccount(db, householdId, command.toAccountId),
  ]);
  if (
    accountUnavailableOn(command.fromAccountId, source, command.startDate)
    || accountUnavailableOn(command.toAccountId, destination, command.startDate)
  ) {
    throw new FinanceResourceNotFoundError("Account");
  }
  const sourceCurrency = source == null
    ? undefined
    : financeCurrency(source.currency);
  const destinationCurrency = destination == null
    ? undefined
    : financeCurrency(destination.currency);
  if (sourceCurrency != null && sourceCurrency !== command.currency) {
    throw new FinanceValidationError(
      "A recurring flow must use its source account currency",
    );
  }
  const needsConversion = destinationCurrency != null
    && destinationCurrency !== command.currency;
  if (needsConversion !== (command.conversion != null)) {
    throw new FinanceValidationError(
      needsConversion
        ? "A cross-currency recurring flow needs conversion details"
        : "Conversion details only apply to a cross-currency recurring flow",
    );
  }
  if (
    command.conversion != null
    && command.conversion.receivedCurrency !== destinationCurrency
  ) {
    throw new FinanceValidationError(
      "The received currency must match the destination account",
    );
  }
  return {
    destinationAccountId: destination?.accountId,
    sourceAccountId: source?.accountId,
  };
}

async function recurringFlowLogicalIdExists(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  flowId: string,
): Promise<boolean> {
  const [record] = await db.select({ id: planRecord.id }).from(planRecord)
    .where(and(
      eq(planRecord.householdId, householdId),
      eq(planRecord.planKind, "recurring_flow"),
      eq(planRecord.externalKey, flowId),
    ))
    .limit(1);
  return record != null;
}

async function currentRecurringFlowVersion(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  flowId: string,
) {
  const successor = alias(planRecord, "current_recurring_flow_successor");
  const [current] = await db.select({
    fromAccountId: recurringFlowPlan.fromAccountId,
    toAccountId: recurringFlowPlan.toAccountId,
    startOn: recurringFlowPlan.startOn,
    endOn: recurringFlowPlan.endOn,
    logicalId: planRecord.logicalId,
    planId: planRecord.id,
    version: planRecord.version,
  }).from(recurringFlowPlan).innerJoin(planRecord, and(
    eq(planRecord.householdId, recurringFlowPlan.householdId),
    eq(planRecord.id, recurringFlowPlan.planId),
  )).leftJoin(successor, and(
    eq(successor.householdId, planRecord.householdId),
    eq(successor.supersedesPlanId, planRecord.id),
  )).where(and(
    eq(recurringFlowPlan.householdId, householdId),
    eq(planRecord.externalKey, flowId),
    eq(planRecord.isDeleted, false),
    isNull(successor.id),
  )).limit(1);
  return current;
}

async function persistRecurringFlow(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: CreateRecurringFlowCommand,
  accounts: Awaited<ReturnType<typeof resolveRecurringFlowAccounts>>,
) {
  const logicalId = crypto.randomUUID();
  const [created] = await db.insert(planRecord).values({
    createdByUserId: actorUserId,
    externalKey: command.flowId,
    householdId,
    logicalId,
    planKind: "recurring_flow",
    version: 1,
  }).returning({ id: planRecord.id });
  if (!created) throw new Error("Recurring flow plan creation failed");
  await db.insert(recurringFlowPlan).values({
    amount: command.amount == null ? undefined : String(command.amount),
    compensationKind: command.compensationKind,
    conversionFeeAmount:
      command.conversion?.feeAmount == null
        ? undefined
        : String(command.conversion.feeAmount),
    conversionProvider: command.conversion?.provider.trim(),
    currency: command.currency,
    endOn: command.endDate,
    formulaFloor:
      command.formula == null ? undefined : String(command.formula.floor),
    formulaPercent:
      command.formula == null
        ? undefined
        : String(command.formula.percentOfBalance),
    frequency: command.frequency,
    fromAccountId: accounts.sourceAccountId,
    grossAmount:
      command.grossAmount == null ? undefined : String(command.grossAmount),
    householdId,
    name: command.name.trim(),
    planId: created.id,
    receivedAmount:
      command.conversion == null
        ? undefined
        : String(command.conversion.receivedAmount),
    receivedCurrency: command.conversion?.receivedCurrency,
    startOn: command.startDate,
    toAccountId: accounts.destinationAccountId,
  });
  return { resourceId: created.id, externalKey: command.flowId, version: 1 };
}

export async function createRecurringFlow(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: CreateRecurringFlowCommand,
): Promise<RecurringFlowCommandResult> {
  assertSha256(command.requestSha256);
  validateRecurringFlowCommand(command);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "recurring_flow_plan",
    responseStatus: 201,
    async persist(tx) {
      if (await recurringFlowLogicalIdExists(tx, householdId, command.flowId)) {
        throw new FinanceValidationError("The recurring flow already exists");
      }
      const accounts = await resolveRecurringFlowAccounts(tx, householdId, command);
      return persistRecurringFlow(tx, householdId, actorUserId, command, accounts);
    },
    result: async (resource, tx) => ({
      flowId: command.flowId,
      version: await recordedPlanVersion(tx, householdId, resource),
    }),
  });
}

async function persistRecurringFlowDeletion(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: DeleteRecurringFlowCommand,
  current: NonNullable<Awaited<ReturnType<typeof currentRecurringFlowVersion>>>,
) {
  const version = current.version + 1;
  const [deleted] = await db.insert(planRecord).values({
    createdByUserId: actorUserId,
    externalKey: command.flowId,
    householdId,
    isDeleted: true,
    logicalId: current.logicalId,
    planKind: "recurring_flow",
    supersedesPlanId: current.planId,
    version,
  }).returning({ id: planRecord.id });
  if (!deleted) throw new Error("Recurring flow deletion failed");
  return { resourceId: deleted.id, externalKey: command.flowId, version };
}

async function requireNoJobMoveReferences(db: FinanceCommandDatabase, householdId: string, flowId: string) {
  const successor = alias(planRecord, "job_move_flow_reference_successor");
  const [ref] = await db.select({ planId: jobMoveFlowLink.planId }).from(jobMoveFlowLink)
    .innerJoin(planRecord, and(eq(planRecord.householdId, jobMoveFlowLink.householdId), eq(planRecord.id, jobMoveFlowLink.planId)))
    .leftJoin(successor, and(eq(successor.householdId, planRecord.householdId), eq(successor.supersedesPlanId, planRecord.id)))
    .where(and(eq(jobMoveFlowLink.householdId, householdId), eq(jobMoveFlowLink.kind, "recurring"),
      eq(jobMoveFlowLink.flowId, flowId), eq(planRecord.isDeleted, false), isNull(successor.id)))
    .limit(1);
  if (ref) throw new FinanceValidationError("A saved job-move scenario still uses this recurring flow");
}

export async function deleteRecurringFlow(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: DeleteRecurringFlowCommand,
): Promise<RecurringFlowCommandResult> {
  assertSha256(command.requestSha256);
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType: "recurring_flow_plan",
    responseStatus: 200,
    async persist(tx) {
      const current = await currentRecurringFlowVersion(
        tx,
        householdId,
        command.flowId,
      );
      if (!current) throw new FinanceResourceNotFoundError("Recurring flow");
      await requireNoJobMoveReferences(tx, householdId, command.flowId);
      return persistRecurringFlowDeletion(tx, householdId, actorUserId, command, current);
    },
    result: async (resource, tx) => ({
      flowId: command.flowId,
      version: await recordedPlanVersion(tx, householdId, resource),
    }),
  });
}

async function currentIncomeHistoryRows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  const correction = alias(financialRecord, "income_correction");
  return db.select({
    memberId: financialEntity.externalKey,
    personId: incomeFact.personId,
    amount: incomeFact.amount,
    currency: incomeFact.currency,
    date: financialRecord.validFrom,
    recordId: financialRecord.id,
  }).from(financialRecord).innerJoin(incomeFact, and(
    eq(incomeFact.householdId, financialRecord.householdId),
    eq(incomeFact.recordId, financialRecord.id),
  )).leftJoin(financialEntity, and(
    eq(financialEntity.householdId, incomeFact.householdId),
    eq(financialEntity.id, incomeFact.personId),
  )).leftJoin(correction, and(
    eq(correction.householdId, financialRecord.householdId),
    eq(correction.correctsRecordId, financialRecord.id),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    eq(financialRecord.recordKind, "income"),
    eq(financialRecord.isVoid, false),
    isNull(correction.id),
  )).orderBy(financialRecord.validFrom);
}

export const loadHouseholdIncomeHistory = householdSnapshot(readHouseholdIncomeHistory);

export async function readHouseholdIncomeHistory(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const [rows, state] = await Promise.all([
    currentIncomeHistoryRows(db, householdId),
    db.select({ revision: householdState.revision })
      .from(householdState)
      .where(eq(householdState.householdId, householdId))
      .limit(1)
      .then(([value]) => value),
  ]);
  if (!state) throw new Error("Household state is missing");
  return {
    income: rows.map((row) => ({
      ...(row.memberId == null ? {} : {memberId: row.memberId}),
      amount: Number(row.amount),
      currency: financeCurrency(row.currency),
      date: row.date,
      recordId: row.recordId,
    })),
    revision: state.revision,
    role,
  };
}

function validateIncomeHistoryCommand(
  command: ReplaceIncomeHistoryCommand,
): void {
  const dates = new Set<string>();
  const recordIds = new Set<string>();
  for (const row of command.income) {
    if (row.memberId != null && row.memberId !== (command.memberId ?? "primary"))
      throw new FinanceValidationError("Income must belong to the selected member");
    if (!Number.isFinite(row.amount) || row.amount < 0) {
      throw new FinanceValidationError("Income amounts cannot be negative");
    }
    if (dates.has(row.date)) {
      throw new FinanceValidationError("Income dates must be unique");
    }
    if (recordIds.has(row.recordId)) {
      throw new FinanceValidationError("Income record IDs must be unique");
    }
    dates.add(row.date);
    recordIds.add(row.recordId);
  }
}

function incomeHistoryChanges(
  householdId: string,
  actorUserId: string,
  sourceId: string,
  personId: string,
  current: Awaited<ReturnType<typeof currentIncomeHistoryRows>>,
  command: ReplaceIncomeHistoryCommand,
) {
  const incoming = new Map(command.income.map((row) => [row.date, row]));
  function fact(row: ReplaceIncomeHistoryCommand["income"][number]) {
    return {
      personId: command.memberId || row.memberId ? personId : null,
      amount: String(row.amount),
      currency: row.currency,
      householdId,
      recordId: row.recordId,
    };
  }
  const records: Array<typeof financialRecord.$inferInsert> = [];
  const facts: Array<typeof incomeFact.$inferInsert> = [];
  for (const prior of current) {
    const next = incoming.get(prior.date);
    if (!next && command.mode === "merge") continue;
    incoming.delete(prior.date);
    const unchanged = Number(prior.amount) === next?.amount
      && prior.currency === next.currency;
    if (unchanged) continue;
    const recordId = next?.recordId ?? crypto.randomUUID();
    records.push({
      correctsRecordId: prior.recordId,
      createdByUserId: actorUserId,
      householdId,
      id: recordId,
      isVoid: next == null,
      recordKind: "income",
      sourceId,
      validFrom: prior.date,
    });
    if (next) facts.push(fact(next));
  }
  for (const next of incoming.values()) {
    records.push({
      createdByUserId: actorUserId,
      householdId,
      id: next.recordId,
      recordKind: "income",
      sourceId,
      validFrom: next.date,
    });
    facts.push(fact(next));
  }
  return { facts, records };
}

async function persistIncomeHistoryReplacement(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: ReplaceIncomeHistoryCommand,
  revision: number,
): Promise<void> {
  await insertHistorySource(db, householdId, actorUserId, command, revision,
    "Income history replacement");
  const memberId = command.memberId ?? "primary";
  const person = await findHouseholdPerson(db, householdId, memberId);
  if (!person) throw new FinanceValidationError("Choose a member of this household");
  const all = await currentIncomeHistoryRows(db, householdId);
  const current = all.filter(row => (row.memberId ?? "primary") === memberId);
  const otherCurrencies = new Map(all
    .filter(row => (row.memberId ?? "primary") !== memberId)
    .map(row => [row.date, row.currency]));
  for (const row of command.income) {
    const currency = otherCurrencies.get(row.date);
    if (currency && currency !== row.currency) {
      throw new FinanceValidationError("Use the same currency for income on the same date");
    }
  }
  const changes = incomeHistoryChanges(
    householdId,
    actorUserId,
    command.importId,
    person.id,
    current,
    command,
  );
  await insertHistoryRecords(db, changes.records);
  await insertRows(db, incomeFact, changes.facts);
}

export async function replaceIncomeHistory(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: ReplaceIncomeHistoryCommand,
): Promise<IncomeHistoryCommandResult> {
  assertSha256(command.requestSha256);
  validateIncomeHistoryCommand(command);
  const result = await runImportCommand(
    db, householdId, actorUserId, command, "income_history_import", 200,
    async (tx, revision) => {
      await persistIncomeHistoryReplacement(tx, householdId, actorUserId, command, revision);
    },
  );
  return { importId: command.importId, ...result };
}

async function currentCapitalFlowHistoryRows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  accountId?: string,
) {
  const correction = alias(financialRecord, "capital_flow_correction");
  return db.select({
    accountId: financialAccount.externalKey,
    amount: capitalFlowFact.amount,
    currency: capitalFlowFact.currency,
    date: financialRecord.validFrom,
    flowKind: capitalFlowFact.flowKind,
    recordId: financialRecord.id,
  }).from(financialRecord).innerJoin(capitalFlowFact, and(
    eq(capitalFlowFact.householdId, financialRecord.householdId),
    eq(capitalFlowFact.recordId, financialRecord.id),
  )).innerJoin(financialAccount, and(
    eq(financialAccount.householdId, capitalFlowFact.householdId),
    eq(financialAccount.id, capitalFlowFact.accountId),
  )).leftJoin(correction, and(
    eq(correction.householdId, financialRecord.householdId),
    eq(correction.correctsRecordId, financialRecord.id),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    eq(financialRecord.recordKind, "capital_flow"),
    eq(financialRecord.isVoid, false),
    isNull(correction.id),
    accountId == null ? undefined : eq(capitalFlowFact.accountId, accountId),
  )).orderBy(
    capitalFlowFact.accountId,
    financialRecord.validFrom,
    capitalFlowFact.flowKind,
  );
}

export const loadHouseholdCapitalFlowHistory = householdSnapshot(readHouseholdCapitalFlowHistory);

export async function readHouseholdCapitalFlowHistory(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const [rows, state] = await Promise.all([
    currentCapitalFlowHistoryRows(db, householdId),
    db.select({ revision: householdState.revision })
      .from(householdState)
      .where(eq(householdState.householdId, householdId))
      .limit(1)
      .then(([value]) => value),
  ]);
  if (!state) throw new Error("Household state is missing");
  return {
    flows: rows.map((row) => ({
      accountId: row.accountId,
      amount: Number(row.amount),
      date: row.date,
      kind: financeCapitalFlowKind(row.flowKind),
      recordId: row.recordId,
    })),
    revision: state.revision,
    role,
  };
}

function capitalFlowKey(flow: {
  accountId: string;
  date: string;
  kind: FinanceCapitalFlowKind;
}): string {
  return `${flow.accountId}\0${flow.date}\0${flow.kind}`;
}

function validateCapitalFlowHistoryCommand(
  command: ReplaceCapitalFlowHistoryCommand,
): void {
  const keys = new Set<string>();
  const recordIds = new Set<string>();
  for (const flow of command.flows) {
    if (!Number.isFinite(flow.amount)) {
      throw new FinanceValidationError("Capital flow amounts must be finite");
    }
    const key = capitalFlowKey(flow);
    if (keys.has(key)) {
      throw new FinanceValidationError("Capital flow entries must be unique");
    }
    if (recordIds.has(flow.recordId)) {
      throw new FinanceValidationError("Capital flow record IDs must be unique");
    }
    keys.add(key);
    recordIds.add(flow.recordId);
  }
}

async function resolveCapitalFlowAccounts(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  command: ReplaceCapitalFlowHistoryCommand,
) {
  const accountIds = [...new Set(command.flows.map((flow) => flow.accountId))];
  const resolved = await Promise.all(accountIds.map(async (accountId) => ({
    account: await currentAccount(db, householdId, accountId),
    accountId,
  })));
  const accounts = new Map(resolved.map(({ account, accountId }) => [
    accountId,
    account,
  ]));
  for (const flow of command.flows) {
    if (accountUnavailableOn(flow.accountId, accounts.get(flow.accountId), flow.date)) {
      throw new FinanceResourceNotFoundError("Account");
    }
  }
  return accounts;
}

function resolvedCapitalFlowAccount(
  accounts: Awaited<ReturnType<typeof resolveCapitalFlowAccounts>>,
  externalKey: string,
): NonNullable<CurrentAccount> {
  const account = accounts.get(externalKey);
  if (!account) throw new Error("Validated capital-flow account is missing");
  return account;
}

function capitalFlowHistoryChanges(
  householdId: string,
  actorUserId: string,
  sourceId: string,
  current: Awaited<ReturnType<typeof currentCapitalFlowHistoryRows>>,
  flows: ReplaceCapitalFlowHistoryCommand["flows"],
  accounts: Awaited<ReturnType<typeof resolveCapitalFlowAccounts>>,
) {
  const incoming = new Map(flows.map((flow) => [
    capitalFlowKey(flow),
    flow,
  ]));
  const records: Array<typeof financialRecord.$inferInsert> = [];
  const facts: Array<typeof capitalFlowFact.$inferInsert> = [];
  for (const prior of current) {
    const priorKind = financeCapitalFlowKind(prior.flowKind);
    const next = incoming.get(capitalFlowKey({
      accountId: prior.accountId,
      date: prior.date,
      kind: priorKind,
    }));
    if (next != null) incoming.delete(capitalFlowKey(next));
    const unchanged = Number(prior.amount) === next?.amount;
    if (unchanged) continue;
    const recordId = next?.recordId ?? crypto.randomUUID();
    records.push({
      correctsRecordId: prior.recordId,
      createdByUserId: actorUserId,
      householdId,
      id: recordId,
      isVoid: next == null,
      recordKind: "capital_flow",
      sourceId,
      validFrom: prior.date,
    });
    if (next != null) {
      const account = resolvedCapitalFlowAccount(accounts, next.accountId);
      facts.push({
        accountId: account.accountId,
        amount: String(next.amount),
        currency: financeCurrency(account.currency),
        flowKind: storedCapitalFlowKind(next.kind),
        householdId,
        recordId,
      });
    }
  }
  for (const next of incoming.values()) {
    const account = resolvedCapitalFlowAccount(accounts, next.accountId);
    records.push({
      createdByUserId: actorUserId,
      householdId,
      id: next.recordId,
      recordKind: "capital_flow",
      sourceId,
      validFrom: next.date,
    });
    facts.push({
      accountId: account.accountId,
      amount: String(next.amount),
      currency: financeCurrency(account.currency),
      flowKind: storedCapitalFlowKind(next.kind),
      householdId,
      recordId: next.recordId,
    });
  }
  return { facts, records };
}

async function persistCapitalFlowHistoryReplacement(
  db: FinanceCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: ReplaceCapitalFlowHistoryCommand,
  revision: number,
  accounts: Awaited<ReturnType<typeof resolveCapitalFlowAccounts>>,
): Promise<void> {
  await insertHistorySource(db, householdId, actorUserId, command, revision,
    "Capital flow history replacement");
  const current = await currentCapitalFlowHistoryRows(db, householdId);
  const changes = capitalFlowHistoryChanges(
    householdId,
    actorUserId,
    command.importId,
    current,
    command.flows,
    accounts,
  );
  await insertHistoryRecords(db, changes.records);
  await insertRows(db, capitalFlowFact, changes.facts);
}

export async function replaceCapitalFlowHistory(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: ReplaceCapitalFlowHistoryCommand,
): Promise<CapitalFlowHistoryCommandResult> {
  assertSha256(command.requestSha256);
  validateCapitalFlowHistoryCommand(command);
  const result = await runImportCommand(
    db, householdId, actorUserId, command, "capital_flow_history_import", 200,
    async (tx, revision) => {
      const accounts = await resolveCapitalFlowAccounts(tx, householdId, command);
      await persistCapitalFlowHistoryReplacement(tx, householdId, actorUserId, command, revision, accounts);
    },
  );
  return { importId: command.importId, ...result };
}

export type ImportAccountHistoryCommand = RevisionCommand & {
  accountId: string;
  balances: Array<{ date: string; balance: number }>;
  capitalFlows: Array<{ date: string; amount: number }>;
  capitalFlowKind: FinanceCapitalFlowKind;
  replaceCapitalFlows: boolean;
};

function validateAccountHistoryRows(
  command: ImportAccountHistoryCommand,
  account: NonNullable<CurrentAccount>,
): void {
  if (command.balances.length === 0 && command.capitalFlows.length === 0) {
    throw new FinanceValidationError("Provide at least one balance or capital flow");
  }
  for (const row of [...command.balances, ...command.capitalFlows]) {
    if (!Number.isFinite("balance" in row ? row.balance : row.amount)) {
      throw new FinanceValidationError("Imported values must be finite");
    }
    if (accountUnavailableOn(command.accountId, account, row.date)) {
      throw new FinanceResourceNotFoundError("Account");
    }
  }
}

async function persistAccountHistoryChanges(
  tx: RuntimeTransaction,
  householdId: string,
  actorUserId: string,
  sourceId: string,
  requestSha256: string,
  balanceChanges: ReturnType<typeof balanceHistoryChanges>,
  flowChanges: ReturnType<typeof capitalFlowHistoryChanges>,
): Promise<void> {
  const records = [...balanceChanges.records, ...flowChanges.records];
  if (records.length === 0) return;
  await tx.insert(factSource).values({
    contentSha256: requestSha256,
    createdByUserId: actorUserId,
    householdId,
    id: sourceId,
    kind: "file_import",
    label: "Account history import",
  });
  await insertHistoryRecords(tx, records);
  for (let index = 0; index < balanceChanges.facts.length; index += 1_000) {
    await tx.insert(balanceFact).values(balanceChanges.facts.slice(index, index + 1_000));
  }
  for (let index = 0; index < flowChanges.facts.length; index += 1_000) {
    await tx.insert(capitalFlowFact).values(flowChanges.facts.slice(index, index + 1_000));
  }
}

export async function importAccountHistory(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: ImportAccountHistoryCommand,
) {
  const { accountId, capitalFlowKind } = command;
  const balances = new Map(command.balances.map((balance) => [balance.date, {
    ...balance, accountId, recordId: crypto.randomUUID(),
  }]));
  const flows = new Map(command.capitalFlows.map((flow) => [flow.date, {
    ...flow, accountId, kind: capitalFlowKind, recordId: crypto.randomUUID(),
  }]));

  return runHouseholdResourceCommand(db, householdId, actorUserId, command, async (tx) => {
    const account = await currentAccount(tx, householdId, accountId);
    if (!account) throw new FinanceResourceNotFoundError("Account");
    validateAccountHistoryRows(command, account);
    const accounts = new Map([[accountId, account]]);
    const sourceId = crypto.randomUUID();
    const [currentBalances, currentFlows] = await Promise.all([
      balances.size > 0 ? currentBalanceHistoryRows(tx, householdId, account.accountId) : [],
      flows.size > 0 ? currentCapitalFlowHistoryRows(tx, householdId, account.accountId) : [],
    ]);
    const balanceChanges = balanceHistoryChanges(
      householdId, actorUserId, sourceId,
      currentBalances.filter((balance) => balances.has(balance.date)),
      [...balances.values()], accounts,
    );
    const flowChanges = capitalFlowHistoryChanges(
      householdId, actorUserId, sourceId,
      currentFlows.filter((flow) =>
        financeCapitalFlowKind(flow.flowKind) === capitalFlowKind &&
        (command.replaceCapitalFlows || flows.has(flow.date)),
      ),
      [...flows.values()], accounts,
    );
    await persistAccountHistoryChanges(
      tx, householdId, actorUserId, sourceId, command.requestSha256, balanceChanges, flowChanges,
    );
  });
}

async function latestMaterializedDate(db: FinanceCommandDatabase, householdId: string, logicalId: string) {
  const [last] = await db.select({ date: financialRecord.validFrom })
    .from(transferFact)
    .innerJoin(planRecord, and(eq(planRecord.householdId, transferFact.householdId), eq(planRecord.id, transferFact.flowPlanId)))
    .innerJoin(financialRecord, and(eq(financialRecord.householdId, transferFact.householdId), eq(financialRecord.id, transferFact.recordId)))
    .where(and(eq(transferFact.householdId, householdId), eq(planRecord.logicalId, logicalId), currentTransfer(db)))
    .orderBy(desc(financialRecord.validFrom)).limit(1);
  return last?.date;
}

function validateOccurrenceDate(
  dates: { date: string; today: string; lastDate?: string },
  flow: { startOn: string; endOn: string | null },
) {
  const { date, today, lastDate } = dates;
  if (date < flow.startOn || date > today || (flow.endOn != null && date > flow.endOn)
    || (lastDate != null && date <= lastDate)) {
    throw new FinanceValidationError("Occurrences must be in date order, due, and later than any saved occurrence");
  }
}

export async function materializeRecurringFlow(db: RuntimeDatabase, householdId: string, actorUserId: string, command: MaterializeRecurringFlowCommand) {
  if (!command.transfers.length || command.transfers.length > 1000) {
    throw new FinanceValidationError("Materialise between one and one thousand occurrences per request");
  }
  return runHouseholdResourceCommand(db, householdId, actorUserId, command, async (tx) => {
    const flow = await currentRecurringFlowVersion(tx, householdId, command.flowId);
    if (!flow) throw new FinanceResourceNotFoundError("Recurring flow");
    let lastDate = await latestMaterializedDate(tx, householdId, flow.logicalId);
    const today = new Date().toISOString().slice(0, 10);
    for (const transfer of command.transfers) {
      validateTransferCommand(transfer);
      const context = await resolveTransferContext(tx, householdId, transfer);
      validateOccurrenceDate({ date: transfer.date, today, lastDate }, flow);
      if ((context.sourceAccountId ?? null) !== flow.fromAccountId || (context.destinationAccountId ?? null) !== flow.toAccountId) {
        throw new FinanceValidationError("A materialised transfer must use the recurring flow's accounts");
      }
      await persistTransferRows(tx, householdId, actorUserId, transfer, context, flow.planId);
      lastDate = transfer.date;
    }
  });
}

export type ReplaceHouseholdCommand = RevisionCommand & {
  operation: "household.archive" | "household.restore";
  replacementId: string;
};

export type ArchiveHouseholdCommand = ReplaceHouseholdCommand & { operation: "household.archive" };

export async function archiveHousehold(db: RuntimeDatabase, householdId: string, actorUserId: string, command: ArchiveHouseholdCommand) {
  return replaceHousehold(db, householdId, actorUserId, command);
}

export async function replaceHousehold(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: ReplaceHouseholdCommand,
  populate?: (tx: RuntimeTransaction) => Promise<void>,
) {
  assertSha256(command.requestSha256);
  // Once archived, the source no longer has an active role. Authenticate
  // retries against the original actor and command digest on its receipt.
  try {
    const { revision } = await runRevisionCommand(db, householdId, actorUserId, command, {
      resourceType: "replacement_household",
      responseStatus: 201,
      async persist(tx) {
        if (await activeRole(tx, householdId, actorUserId) !== "owner") throw new HouseholdAccessDeniedError();
        const [current] = await tx.update(household).set({ archivedAt: new Date() })
          .where(and(eq(household.id, householdId), isNull(household.archivedAt)))
          .returning({ name: household.name });
        if (!current) throw new FinanceResourceNotFoundError("Active household");
        const [replacement] = await tx.insert(household).values({
          id: command.replacementId, name: current.name, createdByUserId: actorUserId,
        }).onConflictDoNothing().returning({ id: household.id });
        if (!replacement) throw new HouseholdAlreadyExistsError();
        await insertInitialHouseholdOwner(tx, replacement.id, actorUserId);
        // A replacement can contain different people and records. Do not copy grants.
        await populate?.(tx);
        const [state] = await tx.select({ revision: householdState.revision }).from(householdState)
          .where(eq(householdState.householdId, replacement.id));
        if (!state) throw new FinanceResourceNotFoundError("Replacement household");
        return { resourceId: replacement.id, resultRevision: state.revision };
      },
      result: () => ({}),
    });
    return { householdId: command.replacementId.toLowerCase(), revision };
  } catch (error) {
    if (!(error instanceof HouseholdAccessDeniedError)) throw error;
    const [receipt] = await db.select().from(commandReceipt).where(and(
      eq(commandReceipt.householdId, householdId), eq(commandReceipt.idempotencyKey, command.idempotencyKey),
    )).limit(1);
    if (receipt?.status !== "completed") throw error;
    if (receipt.actorUserId !== actorUserId || receipt.operation !== command.operation
      || receipt.requestSha256 !== command.requestSha256 || receipt.resultResourceId !== command.replacementId.toLowerCase()
      || receipt.resultRevision == null) throw new IdempotencyKeyConflictError();
    return { householdId: receipt.resultResourceId, revision: receipt.resultRevision };
  }
}


export type RestoreTransfer = TransferDetails & { flowId?: string };

async function restoredFlowPlans(db: RuntimeTransaction, householdId: string, actorUserId: string, transfers: RestoreTransfer[]) {
  const planIds = new Map<string, string>();
  const flowIds = new Set(transfers.flatMap(({ flowId }) => flowId == null ? [] : [flowId]));
  for (const logicalId of flowIds) {
    const current = await currentRecurringFlowVersion(db, householdId, logicalId);
    if (current) {
      planIds.set(logicalId, current.planId);
      continue;
    }
    // A deleted recurring flow can still identify the source of a historical transfer.
    const id = crypto.randomUUID();
    await db.insert(planRecord).values({
      id, householdId, externalKey: logicalId, logicalId: id, createdByUserId: actorUserId, planKind: "recurring_flow", version: 1, isDeleted: true,
    });
    planIds.set(logicalId, id);
  }
  return planIds;
}

export async function restoreTransferHistory(
  tx: RuntimeTransaction, householdId: string, actorUserId: string, transfers: RestoreTransfer[],
) {
  if (!transfers.length) return;
  const planIds = await restoredFlowPlans(tx, householdId, actorUserId, transfers);
  const [source] = await tx.insert(factSource).values({
    createdByUserId: actorUserId, householdId, kind: "file_import", label: "Asset Tracker backup transfer history",
  }).returning({ id: factSource.id });
  if (!source) throw new Error("Transfer import source creation failed");
  const accounts = new Map<string, ReturnType<typeof currentAccount>>();
  const findAccount = (key: string) => {
    const found = accounts.get(key);
    if (found) return found;
    const pending = currentAccount(tx, householdId, key);
    accounts.set(key, pending);
    return pending;
  };
  for (let offset = 0; offset < transfers.length; offset += 500) {
    const batch = transfers.slice(offset, offset + 500);
    const facts: Array<typeof transferFact.$inferInsert> = [];
    const records: Array<typeof financialRecord.$inferInsert> = [];
    for (const transfer of batch) {
      validateTransferCommand(transfer);
      const context = await resolveTransferContext(tx, householdId, transfer, findAccount);
      const id = crypto.randomUUID();
      records.push({
        id, householdId, createdByUserId: actorUserId, sourceId: source.id,
        recordKind: "transfer", validFrom: transfer.date,
      });
      facts.push(transferFields(householdId, transfer, context, id, transfer.flowId == null ? undefined : planIds.get(transfer.flowId)));
    }
    await tx.insert(financialRecord).values(records);
    await tx.insert(transferFact).values(facts);
  }
}

export async function restoreAccountClosure(
  tx: RuntimeTransaction, householdId: string, actorUserId: string, accountId: string, closedOn: string,
) {
  const account = await currentAccount(tx, householdId, accountId);
  if (!account) throw new FinanceResourceNotFoundError("Account");
  if (closedOn < account.openedOn) throw new FinanceValidationError("Account closure predates opening");
  await persistAccountPlanVersion(tx, householdId, actorUserId, accountId, account, { closedOn });
}
