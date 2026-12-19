import { and, eq } from "drizzle-orm";
import { PersonalDisclosure } from "personal-finance-contracts/fund-market";
import type { RuntimeDatabase } from "./connection";
import { FinanceValidationError } from "./finance-repository";
import { personalFundHolding as positions } from "./project-schema";
import { user } from "./runtime-schema";

const scope = (userId: string, isin: string) => and(eq(positions.userId, userId), eq(positions.isin, isin));

export async function readPersonalDisclosure(db: RuntimeDatabase, userId: string, isin: string) {
  const rows = await db.select().from(positions).where(scope(userId, isin)).orderBy(positions.ordinal);
  const date = rows[0]?.date;
  if (!date) return null;
  return {
    date,
    holdings: rows.map(({ name, country, sector, weight }) => ({ name, country, sector, weight })),
  };
}

export async function replacePersonalDisclosure(
  db: RuntimeDatabase,
  userId: string,
  isin: string,
  expectedDate: string | null,
  input: PersonalDisclosure | null,
) {
  const snapshot = input && PersonalDisclosure.parse(input);
  if (
    snapshot &&
    (snapshot.date > new Date().toISOString().slice(0, 10) || (expectedDate && snapshot.date < expectedDate))
  )
    throw new FinanceValidationError(
      "Check the disclosure date. It must be at least as recent as your saved file and no later than today.",
    );
  await db.transaction(async (tx) => {
    // Lock the parent even on first import, when there are no positions to lock.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const where = scope(userId, isin);
    const [existing] = await tx.select({ date: positions.date }).from(positions).where(where).limit(1);
    if ((existing?.date ?? null) !== expectedDate)
      throw new FinanceValidationError("Your saved disclosure changed. Reload and check its date.");
    await tx.delete(positions).where(where);
    if (!snapshot) return;
    const rows = snapshot.holdings.map((holding, ordinal) => ({
      ...holding,
      userId,
      isin,
      ordinal,
      date: snapshot.date,
    }));
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(positions).values(rows.slice(i, i + 1000));
  });
}
