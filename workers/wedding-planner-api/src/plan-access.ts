import { and, eq } from "drizzle-orm";
import type { WeddingPlannerDb } from "wedding-planner-data";
import { user } from "wedding-planner-data/schema";
import { z } from "zod";
import { approvedOwner, type AuthEnv, isSyntheticPreview } from "./auth";

const address = z.email().toLowerCase();
const pair = z.strictObject({ owner: address, partner: address });

type Identity = { id: string; email: string; emailVerified: boolean };

// Sharing is a separate decision from admission. Never accept the owner ID
// from the browser, a plan backup, or the order of the approved addresses.
export async function planAccess(
  db: WeddingPlannerDb,
  env: AuthEnv,
  actor: Identity,
) {
  const preview = isSyntheticPreview(env);
  if (!preview && !approvedOwner(env, actor.email, actor.emailVerified))
    return null;

  const personal = { ownerId: actor.id, shared: false };
  if (!env.WEDDING_SHARED_PLAN || env.WEDDING_SHARED_PLAN === "null")
    return personal;

  const { owner, partner } = pair.parse(JSON.parse(env.WEDDING_SHARED_PLAN));
  if (owner === partner) return null;
  const email = actor.email.toLowerCase();
  if (email !== partner && email !== owner) return personal;
  if (!preview && !approvedOwner(env, owner, true)) return null;
  if (email === owner)
    return {
      ownerId: actor.id,
      shared: preview || approvedOwner(env, partner, true),
    };

  // The owner must have completed Google sign-in once. Never create a
  // second private plan while the partner is waiting for that first login.
  const [account] = await db
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        eq(user.email, owner),
        preview ? undefined : eq(user.emailVerified, true),
      ),
    );
  return { ownerId: account?.id, shared: true };
}
