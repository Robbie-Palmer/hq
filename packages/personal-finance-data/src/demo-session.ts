import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { RuntimeDatabase } from "./connection";
import { demoSeed } from "./demo-seed.generated";
import { createFounderHousehold } from "./finance-repository";
import { populateHousehold } from "./household-restore-repository";
import { demoSession, household, user } from "./schema";

export { demoReference } from "./demo-seed.generated";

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
    await populateHousehold(tx, householdId, actorId, tokenHash, demoSeed);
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
