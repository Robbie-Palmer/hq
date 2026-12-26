import { and, eq } from "drizzle-orm";
import { PersonalDisclosure } from "personal-finance-contracts/fund-market";
import type { RuntimeDatabase } from "./connection";
import { FinanceValidationError } from "./finance-repository";
import { personalFundDisclosureRevision as revisions, personalFundHolding as positions } from "./project-schema";
import { user } from "./runtime-schema";

const scope = (userId: string, isin: string) => and(eq(positions.userId, userId), eq(positions.isin, isin));

export function readPersonalDisclosure(db: RuntimeDatabase, userId: string, isin: string) {
  return db.transaction(
    tx => readDisclosure(tx, userId, isin),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function readDisclosure(db: Pick<RuntimeDatabase, "select">, userId: string, isin: string) {
  const [version] = await db.select({ generation: revisions.generation }).from(revisions)
    .where(and(eq(revisions.userId, userId), eq(revisions.isin, isin)));
  const rows = await db.select().from(positions).where(scope(userId, isin)).orderBy(positions.ordinal);
  const date = rows[0]?.date;
  if (!date && !version) return { snapshot: null, revision: null };
  const snapshot = date ? {
    date,
    holdings: rows.map(({ name, country, sector, weight }) => ({ name, country, sector, weight })),
  } : null;
  // Existing imports predate generations. Preserve their tokens until edited.
  // Including the rows also detects edits from an older Worker during rollout.
  const content = version ? [version.generation, snapshot] : snapshot;
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const revision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { snapshot, revision };
}

export async function replacePersonalDisclosure(
  db: RuntimeDatabase,
  userId: string,
  isin: string,
  expectedRevision: string | null,
  input: PersonalDisclosure | null,
) {
  const snapshot = input && PersonalDisclosure.parse(input);
  return db.transaction(async (tx) => {
    // Lock the parent even on first import, when there are no positions to lock.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const where = scope(userId, isin);
    const existing = await readDisclosure(tx, userId, isin);
    if (existing.revision !== expectedRevision) {
      throw new FinanceValidationError("Your saved disclosure changed. Reload and check the holdings.");
    }
    if (snapshot && (snapshot.date > new Date().toISOString().slice(0, 10) ||
        (existing.snapshot && snapshot.date < existing.snapshot.date))) {
      throw new FinanceValidationError(
        "Check the disclosure date. It must be at least as recent as your saved file and no later than today.",
      );
    }
    await tx.delete(positions).where(where);
    const generation = crypto.randomUUID();
    await tx.insert(revisions).values({ userId, isin, generation }).onConflictDoUpdate({
      target: [revisions.userId, revisions.isin], set: { generation },
    });
    if (!snapshot) return (await readDisclosure(tx, userId, isin)).revision;
    const rows = snapshot.holdings.map((holding, ordinal) => ({
      ...holding,
      userId,
      isin,
      ordinal,
      date: snapshot.date,
    }));
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(positions).values(rows.slice(i, i + 1000));
    const stored = await readDisclosure(tx, userId, isin);
    // PostgreSQL rounds each weight independently to ten decimal places.
    if (!PersonalDisclosure.safeParse(stored.snapshot).success) {
      throw new FinanceValidationError("The stored weights exceed 100% after rounding.");
    }
    return stored.revision;
  });
}
