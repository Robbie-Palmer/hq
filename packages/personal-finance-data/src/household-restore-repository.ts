import type { SavedStatePension } from "personal-finance-contracts/state-pension";
import {restorePosition} from "./position-repository";
import type {Position} from "personal-finance-contracts/positions";
import type { HouseholdRelationship } from "personal-finance-contracts/household-relationships";
import { and, eq } from "drizzle-orm";
import { insertRows, type RuntimeDatabase, type RuntimeTransaction } from "./connection";
import {
  type CreateAccountCommand,
  type CreateRecurringFlowCommand,
  type ReplaceBalanceHistoryCommand,
  type ReplaceCapitalFlowHistoryCommand,
  type ReplaceHouseholdCommand,
  type ReplaceIncomeHistoryCommand,
  type RestoreTransfer,
  type UpdateAccountAssumptionsCommand,
  type UpdateHouseholdSettingsCommand,
  type RevisionCommand,
  createAccount,
  createRecurringFlow,
  FinanceValidationError,
  replaceBalanceHistory,
  replaceCapitalFlowHistory,
  replaceHousehold,
  replaceIncomeHistory,
  restoreAccountClosure,
  restoreTransferHistory,
  saveHouseholdPerson,
  saveHouseholdRelationship,
  updateAccountAssumptions,
  updateHouseholdSettings,
} from "./finance-repository";
import type { HmrcEmploymentLabelRecord, HmrcEmploymentObservationRecord } from "./hmrc-repository";
import { type HouseholdPlanning, saveHouseholdPlanning } from "./planning-repository";
import {
  financialEntity,
  hmrcEmploymentLabel,
  hmrcEmploymentObservation,
  hmrcEmploymentObservationSource,
} from "./project-schema";
import { appendSalaryHistory, type SalaryHistoryRecord } from "./salary-repository";

type Account = Omit<CreateAccountCommand, keyof RevisionCommand> & {
  closedOn: string | null;
  expectedReturnChanges?: Array<{ date: string; rate: number }>;
};
type HistoryRows<Rows extends { recordId: string }[]> = Omit<Rows[number], "recordId">[];
type HouseholdRestore = {
  positions?: Position[];
  members: Array<{ id: string; displayName: string; birthMonth?: string; defaultCashAccountId?: string; statePension?: SavedStatePension }>;
  relationships?: HouseholdRelationship[];
  settings: Omit<UpdateHouseholdSettingsCommand, keyof RevisionCommand>;
  accounts: Account[];
  balances: HistoryRows<ReplaceBalanceHistoryCommand["balances"]>;
  income: (HistoryRows<ReplaceIncomeHistoryCommand["income"]>[number] & { memberId?: string })[];
  capitalFlows: HistoryRows<ReplaceCapitalFlowHistoryCommand["flows"]>;
  salary: SalaryHistoryRecord[];
  transfers: RestoreTransfer[];
  recurringFlows: Omit<CreateRecurringFlowCommand, keyof RevisionCommand>[];
  planning: Omit<HouseholdPlanning, "revision">;
  hmrcObservations: HmrcEmploymentObservationRecord[];
  hmrcLabels: HmrcEmploymentLabelRecord[];
};

export type RestoreHouseholdCommand = ReplaceHouseholdCommand & {
  operation: "household.restore";
  data: HouseholdRestore;
};

class HouseholdRestoreWriter {
  private revision = 0;

  constructor(
    readonly tx: RuntimeTransaction,
    readonly householdId: string,
    readonly actorId: string,
    private readonly requestSha256: string,
  ) {}

  async apply<T extends RevisionCommand>(
    command: (
      db: RuntimeTransaction,
      householdId: string,
      actorId: string,
      command: T,
    ) => Promise<{ revision: number }>,
    input: Omit<T, Exclude<keyof RevisionCommand, "operation">>,
  ) {
    const result = await command(this.tx, this.householdId, this.actorId, {
      ...input,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: this.revision,
      requestSha256: this.requestSha256,
    } as T);
    this.revision = result.revision;
  }
}

async function restorePeople(writer: HouseholdRestoreWriter, members: HouseholdRestore["members"]) {
  if (!members.some(({ id }) => id === "primary")) {
    throw new FinanceValidationError("The backup has no primary household member");
  }
  for (const { id: memberId, displayName, birthMonth, statePension } of members) {
    await writer.apply(saveHouseholdPerson, {
      memberId,
      displayName,
      birthMonth,
      statePension,
      operation: memberId === "primary" ? "household_person.rename" : "household_person.create",
    });
  }
}

async function restoreDefaultCashAccounts(writer: HouseholdRestoreWriter, members: HouseholdRestore["members"]) {
  for (const { id: memberId, displayName, defaultCashAccountId } of members) {
    if (defaultCashAccountId) await writer.apply(saveHouseholdPerson, {
      memberId, displayName, defaultCashAccountId, operation: "household_person.rename",
    });
  }
}

async function restoreAccounts(writer: HouseholdRestoreWriter, accounts: Account[]) {
  for (const {
    propertyProfile: _profile,
    linkedAccountId: _link,
    closedOn: _closed,
    expectedReturnChanges: _changes,
    ...account
  } of accounts) {
    await writer.apply(createAccount, { ...account, operation: "account.create" });
  }
  for (const { accountId, expectedReturnChanges, linkedAccountId,propertyProfile } of accounts) {
    const save = (input: Pick<UpdateAccountAssumptionsCommand, "propertyProfile"|"linkedAccountId" | "returnChange">) =>
      writer.apply(updateAccountAssumptions, {
        accountId,
        operation: "account_assumptions.update",
        ...input,
      });
    if (linkedAccountId != null || propertyProfile) await save({ linkedAccountId,propertyProfile });
    for (const { date, rate } of expectedReturnChanges ?? []) {
      await save({ returnChange: { effectiveFrom: date, rate } });
    }
  }
}

function withRecordIds<T extends object>(rows: T[]) {
  return rows.map((row) => ({ ...row, recordId: crypto.randomUUID() }));
}

async function restoreHistories(writer: HouseholdRestoreWriter, data: HouseholdRestore) {
  if (data.balances.length)
    await writer.apply(replaceBalanceHistory, {
      operation: "balance_history.replace",
      balances: withRecordIds(data.balances),
      importId: crypto.randomUUID(),
    });
  if (data.capitalFlows.length)
    await writer.apply(replaceCapitalFlowHistory, {
      operation: "capital_flow_history.replace",
      flows: withRecordIds(data.capitalFlows),
      importId: crypto.randomUUID(),
    });
  const incomeByMember = new Map<string, HouseholdRestore["income"]>();
  for (const row of data.income) {
    const key = row.memberId ?? "primary";
    const rows = incomeByMember.get(key) ?? [];
    rows.push(row);
    incomeByMember.set(key, rows);
  }
  for (const [memberId, rows] of incomeByMember) {
    await writer.apply(replaceIncomeHistory, {
      memberId: memberId === "primary" ? undefined : memberId,
      operation: "income_history.replace",
      income: withRecordIds(rows),
      importId: crypto.randomUUID(),
    });
  }
  if (data.salary.length)
    await writer.apply(appendSalaryHistory, {
      operation: "salary_history.append",
      records: data.salary,
      batchId: crypto.randomUUID(),
    });
}

function rowIds<T extends { id: string }>(rows: T[]): Map<string, string> {
  const ids = new Map(rows.map(({ id }) => [id, crypto.randomUUID()]));
  if (ids.size !== rows.length)
    throw new FinanceValidationError("The backup contains duplicate HMRC records");
  return ids;
}

function requiredRef(map: ReadonlyMap<string, string>, id: string): string {
  const reference = map.get(id);
  if (!reference)
    throw new FinanceValidationError("An HMRC backup record refers to a missing member or correction");
  return reference;
}

async function restoreHmrc(writer: HouseholdRestoreWriter, data: HouseholdRestore) {
  const { tx, householdId, actorId: createdByUserId } = writer;
  const observations = rowIds(data.hmrcObservations);
  const labels = rowIds(data.hmrcLabels);
  const people = await tx
    .select({ id: financialEntity.id, key: financialEntity.externalKey })
    .from(financialEntity)
    .where(and(eq(financialEntity.householdId, householdId), eq(financialEntity.kind, "person")));
  const members = new Map(people.flatMap(({ id, key }) => (key == null ? [] : [[key, id] as const])));
  const base = (row: HmrcEmploymentObservationRecord | HmrcEmploymentLabelRecord) => ({
    householdId,
    createdByUserId,
    externalKey: row.id,
    memberEntityId: requiredRef(members, row.memberId),
    payeReference: row.payeReference,
    taxYear: row.taxYear,
  });
  if (observations.size) {
    await tx.insert(hmrcEmploymentObservation).values(
      data.hmrcObservations.map((row) => ({
        ...base(row),
        id: requiredRef(observations, row.id),
        acceptedAt: new Date(row.acceptedAt),
        correctsObservationId: row.correctsId == null ? undefined : requiredRef(observations, row.correctsId),
        observedIncomeTax: row.observedIncomeTax?.toString(),
        observedTaxablePay: row.observedTaxablePay?.toString(),
      })),
    );
    await insertRows(tx, hmrcEmploymentObservationSource,
      data.hmrcObservations.flatMap((row) =>
        row.sources.map((source, ordinal) => ({
          ...source,
          householdId,
          observationId: requiredRef(observations, row.id),
          ordinal,
          importedAt: new Date(source.importedAt),
        })),
      ),
    );
  }
  if (labels.size)
    await tx.insert(hmrcEmploymentLabel).values(
      data.hmrcLabels.map((row) => ({
        ...base(row),
        id: requiredRef(labels, row.id),
        label: row.label,
        recordedAt: new Date(row.recordedAt),
        correctsLabelId: row.correctsId == null ? undefined : requiredRef(labels, row.correctsId),
      })),
    );
}

async function restorePlanning(writer: HouseholdRestoreWriter, planning: HouseholdRestore["planning"]) {
  const {
    decisionRecords,
    mortgageScenarios,
    futureCashFlows,
    planningCases,
    spendingBaselines,
    emergencyFundPlans,
    fundScenarios: _funds,
    ...otherPlans
  } = planning;
  const operation = "planning.save";
  await writer.apply(saveHouseholdPlanning, {
    ...otherPlans,
    operation,
    cashFlowPlanning: { futureCashFlows, planningCases },
    decisionLedger: { decisionRecords, mortgageScenarios },
    reserveVersions: emergencyFundPlans.length ? emergencyFundPlans : undefined,
  });
  for (const baseline of spendingBaselines.toSorted((a, b) => a.version - b.version)) {
    await writer.apply(saveHouseholdPlanning, {
      spendingBaseline: { ...baseline, status: "active" },
      operation,
    });
  }
}

export async function restoreHousehold(
  db: RuntimeDatabase,
  householdId: string,
  actorId: string,
  command: RestoreHouseholdCommand,
) {
  return replaceHousehold(db, householdId, actorId, command, async (tx) => {
    const { data, replacementId } = command;
    await populateHousehold(tx, replacementId, actorId, command.requestSha256, data);
  });
}

export async function populateHousehold(
  tx: RuntimeTransaction,
  replacementId: string,
  actorId: string,
  requestSha256: string,
  data: HouseholdRestore,
) {
  const writer = new HouseholdRestoreWriter(tx, replacementId, actorId, requestSha256);
  await restorePeople(writer, data.members);
  for (const relationship of data.relationships ?? []) {
    await writer.apply(saveHouseholdRelationship, {
      ...relationship,
      operation: "household_relationship.set",
    });
  }
  await restoreAccounts(writer, data.accounts);
  await writer.apply(updateHouseholdSettings, { ...data.settings, operation: "household_settings.update" });
  for (const flow of data.recurringFlows) {
    await writer.apply(createRecurringFlow, { ...flow, operation: "recurring_flow.create" });
  }
  // A saved investment plan can outlive its account. Rebuild the original
  // links while validating ownership and wrapper, then apply closures.
  if (data.planning.fundScenarios?.length) {
    await writer.apply(saveHouseholdPlanning, {
      operation: "planning.save", fundScenarios: data.planning.fundScenarios,
    });
  }
  for (const { accountId, closedOn } of data.accounts) {
    if (closedOn != null) await restoreAccountClosure(tx, replacementId, actorId, accountId, closedOn);
  }
  await restoreDefaultCashAccounts(writer, data.members);
  await restoreTransferHistory(tx, replacementId, actorId, data.transfers);
  for(const position of data.positions ?? []) await writer.apply(restorePosition,{operation:"position.save",change:{action:"save",position}});
  await restoreHistories(writer, data);
  await restoreHmrc(writer, data);
  await restorePlanning(writer, data.planning);
}
