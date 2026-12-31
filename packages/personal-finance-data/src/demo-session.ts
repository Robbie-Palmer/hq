import { and, eq, gt, lte, sql } from "drizzle-orm";
import { accounts, incomeHistory, snapshots } from "personal-finance-contracts/demo-household";
import type { RuntimeDatabase, RuntimeTransaction } from "./connection";
import {
  createAccount,
  createFounderHousehold,
  replaceBalanceHistory,
  replaceIncomeHistory,
  saveHouseholdPerson,
  type CreateAccountCommand,
} from "./finance-repository";
import { demoSession, household, user } from "./schema";

async function seed(tx: RuntimeTransaction, householdId: string, actorId: string, requestSha256: string) {
  let revision = 0;
  const command = () => ({ requestSha256, expectedRevision: revision, idempotencyKey: crypto.randomUUID() });
  for (const [memberId, displayName] of [
    ["primary", "Alex"],
    ["sam", "Sam"],
  ] as const) {
    ({ revision } = await saveHouseholdPerson(tx, householdId, actorId, {
      ...command(),
      memberId,
      displayName,
      operation: memberId === "primary" ? "household_person.rename" : "household_person.create",
    }));
  }
  const open = accounts.filter((account) => !("closedAt" in account));
  for (const { id, createdAt, ...account } of open) {
    const ownership = ["home", "home-mortgage"].includes(id)
      ? [
          { memberId: "primary", share: 0.6 },
          { memberId: "sam", share: 0.4 },
        ]
      : [{ memberId: ["trading-212-isa", "cardiff-property"].includes(id) ? "sam" : "primary", share: 1 }];
    const input: CreateAccountCommand = {
      ...account,
      ...command(),
      operation: "account.create",
      accountId: id,
      openedOn: createdAt,
      ownership,
    };
    ({ revision } = await createAccount(tx, householdId, actorId, input));
  }
  const balances = snapshots
    .filter((row) => open.some((account) => account.id === row.accountId))
    .map((row) => ({ ...row, recordId: crypto.randomUUID() }));
  ({ revision } = await replaceBalanceHistory(tx, householdId, actorId, {
    ...command(),
    operation: "balance_history.replace",
    importId: crypto.randomUUID(),
    balances,
  }));
  await replaceIncomeHistory(tx, householdId, actorId, {
    ...command(),
    operation: "income_history.replace",
    importId: crypto.randomUUID(),
    income: incomeHistory.map((row) => ({ ...row, recordId: crypto.randomUUID() })),
  });
}

export async function findDemo(db: RuntimeDatabase, tokenHash: string) {
  const [demo] = await db
    .select()
    .from(demoSession)
    .where(and(eq(demoSession.tokenHash, tokenHash), gt(demoSession.expiresAt, sql`now()`)));
  return demo;
}

export async function createDemo(db: RuntimeDatabase, tokenHash: string, sourceHash: string) {
  return db.transaction(async (tx) => {
    // Serialize concurrent allocations from one source without storing the visitor IP.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sourceHash}))`);
    const active = await tx
      .select({ id: demoSession.actorId })
      .from(demoSession)
      .where(and(eq(demoSession.sourceHash, sourceHash), gt(demoSession.expiresAt, sql`now()`)))
      .limit(20);
    if (active.length >= 20) return null;
    const actorId = "demo-" + crypto.randomUUID();
    await tx
      .insert(user)
      .values({ id: actorId, name: "Demo", email: actorId + "@example.invalid", emailVerified: false });
    const { householdId } = await createFounderHousehold(tx, actorId, "Demo household");
    await seed(tx, householdId, actorId, tokenHash);
    const [demo] = await tx
      .insert(demoSession)
      .values({
        tokenHash,
        sourceHash,
        actorId,
        householdId,
        expiresAt: sql`now() + interval '24 hours'`,
      })
      .returning();
    return demo;
  });
}

export async function purgeExpiredDemos(db: RuntimeDatabase) {
  return db.transaction(async (tx) => {
    const expired = await tx
      .select()
      .from(demoSession)
      .where(lte(demoSession.expiresAt, sql`now()`))
      .orderBy(demoSession.expiresAt)
      .limit(100)
      .for("update", { skipLocked: true });
    for (const row of expired) {
      await tx.delete(demoSession).where(eq(demoSession.tokenHash, row.tokenHash));
      await tx
        .delete(household)
        .where(and(eq(household.id, row.householdId), eq(household.createdByUserId, row.actorId)));
      await tx.delete(user).where(eq(user.id, row.actorId));
    }
    return expired.length;
  });
}
