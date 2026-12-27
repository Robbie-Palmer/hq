import { eq } from "drizzle-orm";
import { PersonalCatalogue } from "personal-finance-contracts/fund-market";
import type { RuntimeDatabase } from "./connection";
import { FinanceValidationError } from "./finance-repository";
import { personalCatalogue, personalFund, personalFundAllocation, personalPosition } from "./project-schema";
import { user } from "./runtime-schema";

export function readPersonalCatalogue(db: RuntimeDatabase, userId: string) {
  return db.transaction(
    async (tx) => {
      const [head] = await tx.select().from(personalCatalogue).where(eq(personalCatalogue.userId, userId));
      const entries = await tx
        .select()
        .from(personalFund)
        .where(eq(personalFund.userId, userId))
        .orderBy(personalFund.name);
      const allocations = await tx
        .select()
        .from(personalFundAllocation)
        .where(eq(personalFundAllocation.userId, userId));
      const positions = await tx.select().from(personalPosition)
        .where(eq(personalPosition.userId, userId)).orderBy(personalPosition.date);
      return PersonalCatalogue.parse({
        ...(positions.length && {positions: positions.map(({ userId, ...position }) => position)}),
        revision: head?.revision ?? 0,
        entries: entries.map(({ userId, ...entry }) => entry),
        allocations: allocations.map(({ userId, ...link }) => link),
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export function savePersonalCatalogue(db: RuntimeDatabase, userId: string, input: PersonalCatalogue) {
  const { revision, entries, allocations, positions } = PersonalCatalogue.parse(input);
  return db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const [head] = await tx.select().from(personalCatalogue).where(eq(personalCatalogue.userId, userId));
    if ((head?.revision ?? 0) !== revision)
      throw new FinanceValidationError("Your catalogue changed. Reload before saving.");
    const next = revision + 1;
    await tx
      .insert(personalCatalogue)
      .values({ userId, revision: next })
      .onConflictDoUpdate({ target: personalCatalogue.userId, set: { revision: next } });
    // Replace only private metadata and proportions. Disclosures survive catalogue updates.
    await tx.delete(personalFund).where(eq(personalFund.userId, userId));
    if (entries.length) await tx.insert(personalFund).values(entries.map((entry) => ({ ...entry, userId })));
    if (allocations.length)
      await tx.insert(personalFundAllocation).values(allocations.map((link) => ({ ...link, userId })));
    // Older clients omit this field when updating the catalogue.
    if (positions) {
      await tx.delete(personalPosition).where(eq(personalPosition.userId, userId));
      if (positions.length) await tx.insert(personalPosition).values(positions.map(p => ({...p, userId})));
    }
    return { revision: next };
  });
}
