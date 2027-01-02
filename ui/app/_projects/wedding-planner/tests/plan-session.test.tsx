import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { authPath, planPath } from "wedding-planner-contracts";
import { newEditorPlan } from "../application/bootstrap";
import { encodeWeddingPlanDraft } from "../application/plan-codec";
import { canonicalWeddingPlan } from "../application/queries";
import { PlanSession, SignOutButton } from "../components/plan-session";
import { PlanStatus } from "../components/plan-status";
import { useWeddingPlan } from "../components/use-wedding-plan";

const key = "wedding-planner:plan:v2";
const local = newEditorPlan(["River", "Ash"]);
const snapshot = {
  id: crypto.randomUUID(),
  revision: 1,
  updatedAt: "2026-11-01T00:00:00.000Z",
  plan: canonicalWeddingPlan(newEditorPlan(["Alex", "Casey"])),
};
const ownerEmail = "alex@example.test";
const missing = () =>
  Response.json(
    { error: { code: "plan_missing" }, ownerEmail },
    { status: 404 },
  );

function Editor() {
  const plan = useWeddingPlan();
  return (
    <>
      <SignOutButton />
      <PlanStatus {...plan} onImport={plan.importPlan} />
      <p>{plan.state?.hosts?.join(" and ")}</p>
      <button
        type="button"
        onClick={() =>
          plan.update((draft) => {
            draft.hosts = ["Alex", "Sam"];
          })
        }
      >
        Edit hosts
      </button>
    </>
  );
}

function show(...responses: Response[]) {
  const send = vi.fn(async () => responses.shift());
  vi.stubGlobal("fetch", send);
  render(
    <PlanSession>
      <Editor />
    </PlanSession>,
  );
  return send;
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});

it("opens the signed-in owner's plan immediately, ignoring previous browser data", async () => {
  const old = encodeWeddingPlanDraft(local);
  localStorage.setItem(key, old);
  sessionStorage.setItem("wedding-planner:server-plan-id", crypto.randomUUID());
  window.history.replaceState(
    null,
    "",
    "/wedding-planner/readiness?signIn=complete&keep=1",
  );
  const send = show(Response.json(snapshot));
  await screen.findByText("Alex and Casey");
  expect(send).toHaveBeenCalledExactlyOnceWith(
    planPath,
    expect.objectContaining({ method: "GET", credentials: "same-origin" }),
  );
  expect(window.location.search).toBe("?keep=1");
  expect(localStorage.getItem(key)).toBe(old);
});

it.each([401, 403])(
  "does not mount the editor without authorization (%i)",
  async (status) => {
    window.history.replaceState(null, "", "/wedding-planner/seating?demo=1");
    localStorage.setItem(key, encodeWeddingPlanDraft(local));
    const send = show(
      new Response(null, { status }),
      new Response(null, { status: 503 }),
    );
    await click("Sign in with Google");
    await screen.findByText(/Could not start Google/);
    expect(send).toHaveBeenLastCalledWith(
      authPath + "/sign-in/social",
      expect.objectContaining({ method: "POST" }),
    );
    expect(screen.queryByText("Edit hosts")).toBeNull();
    expect(screen.queryByText("Use sample plan")).toBeNull();
  },
);

it.each([
  ["denied", /Choose a verified/],
  ["retry", /didn’t finish/],
  ["complete", /didn’t finish/],
] as const)(
  "validates the session even for a %s callback",
  async (result, message) => {
    window.history.replaceState(
      null,
      "",
      "/wedding-planner/readiness?signIn=" + result,
    );
    const send = show(new Response(null, { status: 401 }));
    await screen.findByText(message);
    expect(send).toHaveBeenCalledOnce();
    expect(window.location.search).toBe("");
    expect(screen.queryByText("Edit hosts")).toBeNull();
  },
);

it.each([404, 503])(
  "stays locked on an unexpected status %i",
  async (status) => {
    const send = show(new Response("sensitive details", { status }));
    await screen.findByText("Try again");
    expect(send).toHaveBeenCalledOnce();
    expect(screen.queryByText("Edit hosts")).toBeNull();
    expect(screen.queryByText("sensitive details")).toBeNull();
  },
);

it("creates once on explicit start then saves against the returned revision", async () => {
  window.history.replaceState(null, "", "/wedding-planner/readiness?demo=1");
  const send = show(
    missing(),
    Response.json(snapshot, { status: 201 }),
    Response.json({ ...snapshot, revision: 2 }),
  );
  fireEvent.change(await screen.findByLabelText("First partner"), {
    target: { value: "Alex" },
  });
  fireEvent.change(screen.getByLabelText("Second partner"), {
    target: { value: "Casey" },
  });
  expect(send).toHaveBeenCalledOnce();
  await click("Start a new plan");
  await screen.findByText("Alex and Casey");
  expect(send).toHaveBeenNthCalledWith(
    2,
    planPath,
    expect.objectContaining({
      method: "POST",
      body: expect.stringContaining(ownerEmail),
    }),
  );
  await click("Edit hosts");
  await waitFor(() =>
    expect(send).toHaveBeenNthCalledWith(
      3,
      planPath,
      expect.objectContaining({
        method: "PUT",
        body: expect.stringContaining('"expectedRevision":1'),
      }),
    ),
  );
  expect(localStorage).toHaveLength(0);
  expect(sessionStorage).toHaveLength(0);
});

it("keeps creation available after a transient failure", async () => {
  const send = show(
    missing(),
    new Response(null, { status: 503 }),
    Response.json(snapshot, { status: 201 }),
  );
  await click("Use sample plan");
  expect(await screen.findByText(/server is unavailable/)).toBeVisible();
  await click("Use sample plan");
  expect(await screen.findByText(/fictional guests/)).toBeVisible();
  expect(send).toHaveBeenNthCalledWith(
    3,
    planPath,
    expect.objectContaining({ method: "POST" }),
  );
  expect(screen.queryByText(/server is unavailable/)).toBeNull();
});

it("locks the plan on an expired session", async () => {
  show(Response.json(snapshot), new Response(null, { status: 401 }));
  await screen.findByText("Alex and Casey");
  await click("Edit hosts");
  await screen.findByText("Sign in with Google");
  expect(screen.queryByText("Edit hosts")).toBeNull();
});

it("revokes the cookie before removing the plan on logout", async () => {
  const send = show(
    Response.json(snapshot),
    new Response(null, { status: 503 }),
    Response.json({ success: true }),
  );
  await screen.findByText("Alex and Casey");
  await click("Sign out");
  await screen.findByText(/Could not sign out/);
  await click("Sign out");
  await screen.findByText("Sign in with Google");
  expect(send).toHaveBeenLastCalledWith(
    authPath + "/sign-out",
    expect.objectContaining({ method: "POST" }),
  );
  expect(screen.queryByText("Alex and Casey")).toBeNull();
});

it("keeps the partner out of the editor until the owner has signed in once", async () => {
  show(
    Response.json(
      { error: { code: "access_denied" } },
      { status: 403, headers: { "X-Wedding-Plan-Access": "owner-pending" } },
    ),
    Response.json({ success: true }),
  );
  expect(
    await screen.findByText(/partner needs to sign in once/),
  ).toBeVisible();
  expect(screen.queryByText("Use sample plan")).toBeNull();
  await click("Sign out");
  expect(await screen.findByText("Sign in with Google")).toBeVisible();
});

it("keeps shared plan context stable across parent renders and publishes edits", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(snapshot, {
          headers: { "X-Wedding-Plan-Access": "shared" },
        }),
      )
      .mockResolvedValueOnce(Response.json({ ...snapshot, revision: 2 })),
  );
  const { result, rerender } = renderHook(() => useWeddingPlan(), {
    wrapper: PlanSession,
  });
  await waitFor(() =>
    expect(result.current?.state?.hosts).toEqual(["Alex", "Casey"]),
  );
  const loaded = result.current;
  expect(loaded.shared).toBe(true);
  rerender();
  expect(result.current).toBe(loaded);

  await act(async () => {
    loaded.update((draft) => {
      draft.hosts = ["Alex", "Sam"];
    });
    await loaded.flush();
  });
  expect(result.current.state?.hosts).toEqual(["Alex", "Sam"]);
  expect(result.current.saving).toBe(false);
});

it("marks a shared plan and protects the partner's draft during a conflict", async () => {
  show(
    Response.json(snapshot, { headers: { "X-Wedding-Plan-Access": "shared" } }),
    new Response(null, { status: 409 }),
  );
  const refresh = await screen.findByRole("button", { name: "Refresh plan" });
  expect(refresh).toBeEnabled();
  await click("Edit hosts");
  expect(await screen.findByText(/server plan changed/)).toBeVisible();
  expect(refresh).toBeDisabled();
});

it("shows both partners that the first plan will be shared", async () => {
  const empty = missing();
  empty.headers.set("X-Wedding-Plan-Access", "shared");
  show(empty);
  expect(await screen.findByText(/You and your partner share/)).toBeVisible();
});
