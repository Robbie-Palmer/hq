import { and, eq, isNull, sql } from "drizzle-orm";
import type { RuntimeDatabase, RuntimeTransaction, RuntimeWriter } from "./connection";
import { commandReceipt, household, householdMembership, householdState } from "./project-schema";

export type HouseholdAccessRole = "owner" | "editor" | "viewer";

export class HouseholdAccessDeniedError extends Error {
  constructor() {
    super("The user is not an active member of this household");
    this.name = "HouseholdAccessDeniedError";
  }
}

export class HouseholdRevisionConflictError extends Error {
  readonly actualRevision: number;
  readonly expectedRevision: number;

  constructor(expectedRevision: number, actualRevision: number) {
    super("The household changed since it was loaded");
    this.name = "HouseholdRevisionConflictError";
    this.actualRevision = actualRevision;
    this.expectedRevision = expectedRevision;
  }
}

export class IdempotencyKeyConflictError extends Error {
  constructor() {
    super("The idempotency key was already used for a different command");
    this.name = "IdempotencyKeyConflictError";
  }
}

export type RevisionCommand = {
  operation: string;
  expectedRevision: number;
  idempotencyKey: string;
  requestSha256: string;
};

// These endpoints read and mutate the complete household. A claimed profile
// can only use a separately scoped projection once record grants are available.
export function wholeHouseholdAccess(userId: string) {
  return and(
    eq(household.createdByUserId, userId),
    eq(householdMembership.userId, userId),
    eq(householdMembership.status, "active"),
    eq(householdMembership.role, "owner"),
    isNull(household.archivedAt),
  );
}

export async function activeRole(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  userId: string,
): Promise<HouseholdAccessRole | null> {
  const [membership] = await db
    .select({ role: householdMembership.role })
    .from(householdMembership)
    .innerJoin(household, eq(household.id, householdMembership.householdId))
    .where(and(
      eq(householdMembership.householdId, householdId),
      wholeHouseholdAccess(userId),
    ))
    .limit(1);
  return membership?.role ?? null;
}

async function advanceHouseholdRevision(
  db: RuntimeTransaction,
  householdId: string,
  expectedRevision: number,
): Promise<number | null> {
  const [advanced] = await db.update(householdState).set({
    revision: sql`${householdState.revision} + 1`,
    updatedAt: new Date(),
  }).where(and(
    eq(householdState.householdId, householdId),
    eq(householdState.revision, expectedRevision),
  )).returning({ revision: householdState.revision });
  return advanced?.revision ?? null;
}

type Resource = {
  resourceId: string;
  externalKey?: string | null;
  version?: number;
  // Replacement commands advance the source but return the new household's revision.
  resultRevision?: number;
};

type RevisionWrite<T extends object> = {
  resourceType: string;
  responseStatus: 200 | 201;
  persist: (tx: RuntimeTransaction, revision: number) => Promise<Resource>;
  result: (resource: Resource, tx: RuntimeTransaction) => T | Promise<T>;
};

async function revisionConflict(tx: RuntimeTransaction, householdId: string) {
  const [state] = await tx.select({ revision: householdState.revision })
    .from(householdState).where(eq(householdState.householdId, householdId)).limit(1);
  return { conflictActualRevision: state?.revision ?? -1 };
}

async function replayCommand<T extends object>(
  tx: RuntimeTransaction,
  householdId: string,
  actorUserId: string,
  command: RevisionCommand,
  write: RevisionWrite<T>,
) {
  const [prior] = await tx.select().from(commandReceipt).where(and(
    eq(commandReceipt.householdId, householdId),
    eq(commandReceipt.idempotencyKey, command.idempotencyKey),
  )).limit(1);
  if (prior?.actorUserId !== actorUserId || prior.operation !== command.operation
      || prior.requestSha256 !== command.requestSha256) {
    throw new IdempotencyKeyConflictError();
  }
  if (prior.status === "rejected" && prior.errorCode === "revision_conflict") {
    return revisionConflict(tx, householdId);
  }
  if (prior.status !== "completed" || !prior.resultResourceId || prior.resultRevision == null) {
    throw new Error("The command is already in progress");
  }
  const result = await write.result({
    resourceId: prior.resultResourceId,
    externalKey: prior.resultExternalKey,
  }, tx);
  return { result, replayed: true, revision: prior.resultRevision };
}

// Authorise before looking up receipts, including retries. Only revision
// conflicts commit a rejection. An exception during persistence rolls back
// the receipt, the revision increment and the domain writes together.
export async function runRevisionCommand<T extends object>(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: RevisionCommand,
  write: RevisionWrite<T>,
): Promise<T & { replayed: boolean; revision: number }> {
  const key = and(
    eq(commandReceipt.householdId, householdId),
    eq(commandReceipt.idempotencyKey, command.idempotencyKey),
  );
  const outcome = await db.transaction(async (tx) => {
    // All writers, including archive, take the same lock before claiming a
    // receipt or advancing state. A queued writer sees the committed archive.
    const [owner] = await tx.select({ id: household.id }).from(household)
      .where(and(eq(household.id, householdId), eq(household.createdByUserId, actorUserId),
        isNull(household.archivedAt))).for("update");
    if (!owner) throw new HouseholdAccessDeniedError();
    const role = await activeRole(tx, householdId, actorUserId);
    if (role !== "owner" && role !== "editor") throw new HouseholdAccessDeniedError();
    const [claimed] = await tx.insert(commandReceipt).values({
      actorUserId,
      expectedRevision: command.expectedRevision,
      expiresAt: sql`now() + interval '30 days'`,
      householdId,
      idempotencyKey: command.idempotencyKey,
      operation: command.operation,
      requestSha256: command.requestSha256,
      status: "running",
    }).onConflictDoNothing().returning({ key: commandReceipt.idempotencyKey });
    if (!claimed) {
      return replayCommand(tx, householdId, actorUserId, command, write);
    }

    const revision = await advanceHouseholdRevision(tx, householdId, command.expectedRevision);
    if (revision == null) {
      await tx.update(commandReceipt).set({
        completedAt: new Date(),
        errorCode: "revision_conflict",
        responseStatus: 409,
        status: "rejected",
      }).where(key);
      return revisionConflict(tx, householdId);
    }
    const resource = await write.persist(tx, revision);
    await tx.update(commandReceipt).set({
      completedAt: new Date(),
      responseStatus: write.responseStatus,
      resultExternalKey: resource.externalKey,
      resultResourceId: resource.resourceId,
      resultResourceType: write.resourceType,
      resultRevision: resource.resultRevision ?? revision,
      status: "completed",
    }).where(key);
    return { result: await write.result(resource, tx), replayed: false, revision: resource.resultRevision ?? revision };
  });
  if ("conflictActualRevision" in outcome) {
    throw new HouseholdRevisionConflictError(command.expectedRevision, outcome.conflictActualRevision);
  }
  return { ...outcome.result, replayed: outcome.replayed, revision: outcome.revision };
}

export function runImportCommand(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: RevisionCommand & ({ importId: string } | { batchId: string }),
  resourceType: string,
  responseStatus: 200 | 201,
  persist: (tx: RuntimeTransaction, revision: number) => Promise<void>,
) {
  const id = ("importId" in command ? command.importId : command.batchId).toLowerCase();
  return runRevisionCommand(db, householdId, actorUserId, command, {
    resourceType,
    responseStatus,
    async persist(tx, revision) {
      await persist(tx, revision);
      return { resourceId: id };
    },
    result({ resourceId }) {
      if (resourceId !== id) throw new IdempotencyKeyConflictError();
      return {};
    },
  });
}
