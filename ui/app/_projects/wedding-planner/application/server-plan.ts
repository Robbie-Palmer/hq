import {
  authPath,
  missingPlanSchema,
  type PlanSnapshot,
  planPath,
  snapshotSchema,
} from "wedding-planner-contracts";
import type {
  WeddingPlan,
  WeddingPlanRepository,
} from "wedding-planner-domain";

export class PlanServiceError extends Error {
  constructor(readonly status: number) {
    const messages: Record<number, string> = {
      400: "The plan could not be validated. Check the backup before trying again.",
      401: "Sign in to access your server plan.",
      403: "This account cannot access the wedding planner.",
      404: "The saved plan is unavailable.",
      409: "The server plan changed. Export your changes before reloading the latest version.",
      413: "This plan exceeds the 4 MiB upload limit.",
    };
    super(
      messages[status] ??
        "The wedding server is unavailable. Please try again.",
    );
  }
}

async function send(path: string, method: string, data?: object) {
  try {
    return await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: data ? { "Content-Type": "application/json" } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch {
    throw new PlanServiceError(503);
  }
}

async function snapshot(response: Response) {
  if (!response.ok) throw new PlanServiceError(response.status);
  const checked = snapshotSchema.safeParse(
    await response.json().catch(() => null),
  );
  if (!checked.success) throw new PlanServiceError(503);
  return checked.data;
}

export async function checkServerPlan() {
  const response = await send(planPath, "GET");
  if (response.status === 404) {
    const missing = missingPlanSchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!missing.success) throw new PlanServiceError(404);
    return { plan: null, ownerEmail: missing.data.ownerEmail };
  }
  return snapshot(response);
}

export async function copyToServer(plan: WeddingPlan, expectedEmail: string) {
  return snapshot(await send(planPath, "POST", { plan, expectedEmail }));
}

export function serverRepository(initial: PlanSnapshot): WeddingPlanRepository {
  let current = initial;
  return {
    async load() {
      return current.plan;
    },
    async save(plan) {
      const next = await snapshot(
        await send(planPath, "PUT", {
          id: current.id,
          expectedRevision: current.revision,
          plan,
        }),
      );
      if (next.id !== current.id || next.revision !== current.revision + 1)
        throw new PlanServiceError(409);
      current = next;
    },
  };
}

export async function signIn() {
  const response = await send(`${authPath}/sign-in/social`, "POST", {
    provider: "google",
    callbackURL: `${window.location.origin}/wedding-planner/exports`,
    disableRedirect: true,
  });
  const data = response.ok ? await response.json() : null;
  if (
    typeof data?.url !== "string" ||
    new URL(data.url).origin !== "https://accounts.google.com"
  )
    throw new PlanServiceError(503);
  window.location.assign(data.url);
}

export async function signOut() {
  const response = await send(`${authPath}/sign-out`, "POST", {});
  if (!response.ok) throw new PlanServiceError(response.status);
}

const selectionKey = "wedding-planner:server-plan-id";

export function rememberServerPlan(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(selectionKey, id);
    else window.sessionStorage.removeItem(selectionKey);
  } catch {
    // A blocked storage API must not prevent signing out.
  }
}

export async function resumeServerPlan() {
  let id: string | null;
  try {
    id = window.sessionStorage.getItem(selectionKey);
  } catch {
    return null;
  }
  if (!id) return null;
  const current = await checkServerPlan();
  if (!current.plan || current.id !== id) throw new PlanServiceError(404);
  return current;
}
