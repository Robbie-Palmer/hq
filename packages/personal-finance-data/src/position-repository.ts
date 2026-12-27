import { minorUnits } from "finance-money";
import { and, eq, isNull, desc, asc, ne, inArray, count } from "drizzle-orm";
import {
  PositionChangeSchema,
  type Position,
  type PositionChange,
} from "personal-finance-contracts/positions";
import type { RuntimeTransaction, RuntimeWriter } from "./connection";
import {
  FinanceValidationError,
  readHouseholdTransfers,
  readHouseholdAccounts,
  runHouseholdResourceCommand,
  type RevisionCommand,
} from "./finance-repository";
import { financialEntity, householdPosition, positionEntry } from "./project-schema";

async function people(tx: RuntimeTransaction, id: string) {
  return tx
    .select({ id: financialEntity.id, key: financialEntity.externalKey })
    .from(financialEntity)
    .where(
      and(
        eq(financialEntity.householdId, id),
        eq(financialEntity.kind, "person"),
        isNull(financialEntity.archivedAt),
      ),
    );
}

function latestPositions(tx: RuntimeTransaction, id: string) {
  return tx
    .selectDistinctOn([householdPosition.positionId])
    .from(householdPosition)
    .where(eq(householdPosition.householdId, id))
    .orderBy(householdPosition.positionId, desc(householdPosition.revision))
    .as("latest_positions");
}

function entryVersion(current: ReturnType<typeof latestPositions>) {
  return and(
    eq(positionEntry.householdId, current.householdId),
    eq(positionEntry.positionId, current.positionId),
    eq(positionEntry.revision, current.revision),
  );
}

// Called within the authorized, repeatable-read household projection.
export async function readPositions(tx: RuntimeTransaction, id: string): Promise<Position[]> {
  const current = latestPositions(tx, id);
  const rows = await tx
    .select({
      p: {
        positionId: current.positionId,
        name: current.name,
        kind: current.kind,
        propertyKey: current.propertyKey,
        creditor: current.creditor,
        debtor: current.debtor,
        outsideParty: current.outsideParty,
      },
      e: positionEntry,
    })
    .from(current)
    .innerJoin(positionEntry, entryVersion(current))
    .where(eq(current.voided, false))
    .orderBy(asc(current.positionId), asc(positionEntry.ordinal));
  if (!rows.length) return [];
  const keys = new Map((await people(tx, id)).map((m) => [m.id, m.key]));
  const result = new Map<string, Position>();
  for (const { p, e } of rows) {
    const position: Position = result.get(p.positionId) ?? {
      positionId: p.positionId,
      name: p.name,
      kind: p.kind,
      propertyKey: p.propertyKey ?? undefined,
      outsideParty: p.outsideParty ?? undefined,
      creditor: p.creditor ? (keys.get(p.creditor) ?? undefined) : undefined,
      debtor: p.debtor ? (keys.get(p.debtor) ?? undefined) : undefined,
      entries: [],
    };
    position.entries.push({
      date: e.date,
      kind: e.kind,
      amountPence: e.amountPence,
      accountKey: e.accountKey ?? undefined,
      transferKey: e.transferKey ?? undefined,
    });
    result.set(p.positionId, position);
  }
  return [...result.values()];
}

function validatePayments(
  p: Position,
  accounts: Awaited<ReturnType<typeof readHouseholdAccounts>>["accounts"],
  transfers: Awaited<ReturnType<typeof readHouseholdTransfers>>["transfers"],
  used: ReadonlySet<string | undefined>,
) {
  for (const row of p.entries) {
    if (row.accountKey) {
      const a = accounts.find((a) => a.accountId === row.accountKey);
      if (a?.currency !== "GBP" || a.openedOn > row.date || (a.closedOn && a.closedOn < row.date))
        throw new FinanceValidationError("Choose an open GBP account on the payment date.");
    }
    if (row.transferKey) {
      const t = transfers.find((t) => t.transferId === row.transferKey);
      if (
        !t ||
        used.has(row.transferKey) ||
        t.currency !== "GBP" ||
        t.date !== row.date ||
        minorUnits(t.amount) !== row.amountPence
      )
        throw new FinanceValidationError("Choose an unused transfer with the same date and amount.");
    }
  }
}

async function validateLinks(
  tx: RuntimeTransaction,
  id: string,
  user: string,
  p: Position,
  restoring: boolean,
) {
  const { accounts } = await readHouseholdAccounts(tx, id, user);
  if (p.propertyKey) {
    const home = accounts.find((a) => a.accountId === p.propertyKey);
    if (
      home?.assetType !== "property" ||
      home.currency !== "GBP" ||
      (!restoring && ((home.ownership?.[0]?.memberId ?? "primary") !== p.debtor ||
        (home.ownership?.length ?? 0) > 1))
    )
      throw new FinanceValidationError("Choose a GBP property held by the allocating member.");
  }
  const keys = p.entries.flatMap(entry => entry.transferKey ? [entry.transferKey] : []);
  const latest = latestPositions(tx, id);
  const matches = keys.length ? await tx.select({ key: positionEntry.transferKey })
    .from(latest).innerJoin(positionEntry, entryVersion(latest)).where(and(
      eq(latest.voided, false), ne(latest.positionId, p.positionId), inArray(positionEntry.transferKey, keys),
    )) : [];
  const transfers = keys.length ? (await readHouseholdTransfers(tx, id, user)).transfers : [];
  validatePayments(p, accounts, transfers, new Set(matches.map(({ key }) => key ?? undefined)));
}

type PositionCommand = RevisionCommand & { change: PositionChange };

export function savePosition(db: RuntimeWriter, id: string, actor: string, command: PositionCommand) {
  return writePosition(db, id, actor, command, false);
}

// A position in a backup can predate today's ownership split.
export function restorePosition(tx: RuntimeTransaction, id: string, actor: string, command: PositionCommand) {
  return writePosition(tx, id, actor, command, true);
}

async function writePosition(
  db: RuntimeWriter, householdId: string, actor: string, command: PositionCommand, restoring: boolean,
) {
  const parsed = PositionChangeSchema.safeParse(command.change);
  if (!parsed.success)
    throw new FinanceValidationError(parsed.error.issues[0]?.message ?? "Invalid position");
  const change = parsed.data;
  return runHouseholdResourceCommand(db, householdId, actor, command, async (tx) => {
    const positionId = (change.action === "save" ? change.position.positionId : change.positionId).toLowerCase();
    const version = { householdId, positionId, revision: command.expectedRevision + 1, authorId: actor };
    const latest = latestPositions(tx, householdId);
    const [existing] = await tx.select().from(latest)
      .where(and(eq(latest.voided, false), eq(latest.positionId, positionId)));
    if (change.action === "remove") {
      if (!existing) throw new FinanceValidationError("Unknown position.");
      await tx.insert(householdPosition).values({ ...existing, ...version, recordedAt: new Date(), voided: true });
      return;
    }
    if (!existing) {
      const [total] = await tx.select({ value: count() }).from(latest).where(eq(latest.voided, false));
      if (total && total.value >= 1000) throw new FinanceValidationError("Maximum number of household positions reached.");
    }
    const p = { ...change.position, positionId };
    await validateLinks(tx, householdId, actor, p, restoring);
    const members = new Map((await people(tx, householdId)).map((m) => [m.key, m.id]));
    const member = (key?: string) => {
      if (!key) return null;
      const id = members.get(key);
      if (!id) throw new FinanceValidationError("Select a member of this household.");
      return id;
    };
    await tx.insert(householdPosition).values({
      ...version,
      name: p.name,
      kind: p.kind,
      creditor: member(p.creditor),
      debtor: member(p.debtor),
      outsideParty: p.outsideParty,
      propertyKey: p.propertyKey,
      voided: false,
    });
    await tx.insert(positionEntry).values(p.entries.map((entry, ordinal) => ({ ...version, ...entry, ordinal })));
  });
}
