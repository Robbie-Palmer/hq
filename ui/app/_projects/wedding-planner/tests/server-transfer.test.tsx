import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { authPath, planPath } from "wedding-planner-contracts";
import { newEditorPlan } from "../application/bootstrap";
import { encodeWeddingPlanDraft } from "../application/plan-codec";
import { canonicalWeddingPlan } from "../application/queries";
import { rememberServerPlan } from "../application/server-plan";
import { PlanSession } from "../components/plan-session";
import { PlanStatus } from "../components/plan-status";
import { ServerTransfer } from "../components/server-transfer";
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

function TransferScreen() {
  const plan = useWeddingPlan();
  return (
    <>
      <ServerTransfer plan={plan} />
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
  const send = vi.fn<typeof fetch>();
  for (const response of responses) send.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", send);
  render(
    <PlanSession>
      <TransferScreen />
    </PlanSession>,
  );
  return send;
}

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
  localStorage.clear();
});

it("checks the account once on Google return and waits for approval to copy", async () => {
  window.history.replaceState(
    null,
    "",
    "/wedding-planner/exports?signIn=complete&keep=1",
  );
  const backup = encodeWeddingPlanDraft(local);
  localStorage.setItem(key, backup);
  const send = show(missing());
  await screen.findByRole("button", {
    name: "Copy to alex@example.test and open",
  });
  expect(send).toHaveBeenCalledExactlyOnceWith(
    planPath,
    expect.objectContaining({ method: "GET" }),
  );
  expect(window.location.search).toBe("?keep=1");
  expect(sessionStorage.length).toBe(0);
  expect(localStorage.getItem(key)).toBe(backup);
});

it.each([
  ["denied", /Choose a verified Google account/],
  ["retry", /sign-in didn’t finish/],
] as const)(
  "offers a retry after %s without sending the browser plan",
  async (result, message) => {
    window.history.replaceState(
      null,
      "",
      "/wedding-planner/exports?signIn=" + result,
    );
    const send = show(new Response(null, { status: 403 }));
    await screen.findByText(message);
    expect(
      screen.getByRole("button", { name: "Sign in with Google" }),
    ).toBeEnabled();
    expect(window.location.search).toBe("");
    expect(send).not.toHaveBeenCalled();
    await click("Check server");
    await screen.findByText(/This account cannot access/);
    expect(screen.queryByText(message)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign in with Google" }),
    ).toBeEnabled();
  },
);

it("copies only on explicit approval and returns to the unchanged browser plan", async () => {
  const backup = encodeWeddingPlanDraft(local);
  localStorage.setItem(key, backup);
  const send = show(
    missing(),
    Response.json(
      { ...snapshot, plan: canonicalWeddingPlan(local) },
      { status: 201 },
    ),
  );
  await screen.findByText("River and Ash");
  expect(send).not.toHaveBeenCalled();
  await click("Check server");
  const copy = await screen.findByRole("button", {
    name: "Copy to alex@example.test and open",
  });
  expect(send).toHaveBeenCalledTimes(1);
  fireEvent.click(copy);
  await screen.findByText("Editing the server plan");
  expect(send).toHaveBeenLastCalledWith(
    planPath,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        plan: canonicalWeddingPlan(local),
        expectedEmail: ownerEmail,
      }),
    }),
  );
  expect(Object.values(sessionStorage)).toEqual([snapshot.id]);
  await click("Return to browser copy");
  await screen.findByText("Private server plan");
  expect(localStorage.getItem(key)).toBe(backup);
  expect(sessionStorage.length).toBe(0);
});

it("requires a local plan before copying and reports a changed account", async () => {
  const send = show(missing(), new Response(null, { status: 403 }));
  await click("Check server");
  await screen.findByText(/No server plan yet/);
  for (const [label, value] of [
    ["First partner", "River"],
    ["Second partner", "Ash"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await click("Start a new plan");
  await click(/Copy to alex/);
  await screen.findByText(/This account cannot access/);
  expect(send).toHaveBeenCalledTimes(2);
  expect(screen.getByText("River and Ash")).toBeVisible();
  expect(sessionStorage.length).toBe(0);
});

it("rechecks plan identity before opening and takes the latest revision on retry", async () => {
  const fresh = {
    ...snapshot,
    revision: 2,
    plan: { ...snapshot.plan, hosts: ["Sam", "Lee"] },
  };
  const send = show(
    Response.json(snapshot),
    Response.json({ ...snapshot, id: crypto.randomUUID() }),
    Response.json(snapshot),
    Response.json(fresh),
    new Response(null, { status: 204 }),
  );
  await click("Check server");
  await click(/Open server plan/);
  await screen.findByText(/The server plan changed/);
  expect(sessionStorage.length).toBe(0);
  await click("Check server");
  await click(/Open server plan/);
  await screen.findByText("Sam and Lee");
  await click("Sign out");
  await screen.findByText("Private server plan");
  expect(send).toHaveBeenLastCalledWith(
    `${authPath}/sign-out`,
    expect.objectContaining({ method: "POST" }),
  );
  expect(sessionStorage.length).toBe(0);
  expect(screen.queryByText("Sam and Lee")).toBeNull();
});

it("offers Google after an expired session and rejects an unexpected redirect", async () => {
  const send = show(
    new Response(null, { status: 401 }),
    Response.json({ url: "https://other.example.test/" }),
  );
  await click("Check server");
  await click("Sign in with Google");
  await screen.findByText(/wedding server is unavailable/);
  expect(send).toHaveBeenLastCalledWith(
    `${authPath}/sign-in/social`,
    expect.objectContaining({ method: "POST" }),
  );
});

it("recovers a browser plan when a remembered server plan is unavailable", async () => {
  rememberServerPlan(snapshot.id);
  localStorage.setItem(key, encodeWeddingPlanDraft(local));
  show(missing());
  await screen.findByText("The saved plan is unavailable.");
  await click("Return to browser copy");
  await screen.findByText("River and Ash");
  expect(sessionStorage.length).toBe(0);
});

it("keeps unsaved edits on cancelled exit and retries a temporary error", async () => {
  rememberServerPlan(snapshot.id);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const send = show(
    Response.json(snapshot),
    new Response(null, { status: 503 }),
    Response.json({
      ...snapshot,
      revision: 2,
      plan: { ...snapshot.plan, hosts: ["Alex", "Sam"] },
    }),
  );
  await screen.findByText("Alex and Casey");
  await click("Edit hosts");
  await screen.findByText("Changes not saved");
  await click("Return to browser copy");
  await click("Sign out");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
  await click("Retry save");
  await waitFor(() =>
    expect(screen.queryByText("Changes not saved")).toBeNull(),
  );
  expect(send).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Alex and Sam")).toBeVisible();
});

function captureDownload() {
  const download = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  const create = vi.fn((_blob: Blob) => "blob:backup");
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  async function contents() {
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:backup"));
    expect(download).toHaveBeenCalledOnce();
    const file = create.mock.lastCall?.[0];
    if (!file) throw new Error("No file downloaded");
    const reader = new FileReader();
    reader.readAsText(file);
    await waitFor(() => expect(reader.readyState).toBe(FileReader.DONE));
    return String(reader.result);
  }
  return { create, contents };
}

it("keeps a conflicting draft available for download until the user confirms exit", async () => {
  rememberServerPlan(snapshot.id);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const backup = captureDownload();
  show(Response.json(snapshot), new Response(null, { status: 409 }));
  await screen.findByText("Alex and Casey");
  await click("Edit hosts");
  await screen.findByText("Changes not saved");
  expect(screen.queryByText("Retry save")).toBeNull();
  await click("Download unsaved draft");
  expect(JSON.parse(await backup.contents()).hosts).toEqual(["Alex", "Sam"]);
  await click("Return to browser copy");
  await screen.findByText("No plan loaded");
});

it("can recover a corrupt browser copy without trying to save over it", async () => {
  const original = '{"version":2,"guests":[';
  localStorage.setItem(key, original);
  const send = show();
  await screen.findByText("This file is not valid JSON.");
  const backup = captureDownload();
  backup.create.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  await click("Download original browser copy");
  await screen.findByText("The browser copy could not be downloaded.");
  await click("Download original browser copy");
  expect(await backup.contents()).toBe(original);
  expect(
    screen.queryByText("The browser copy could not be downloaded."),
  ).toBeNull();
  expect(localStorage.getItem(key)).toBe(original);
  expect(send).not.toHaveBeenCalled();
});

it("keeps the start form usable after validation and storage failures", async () => {
  show();
  const first = await screen.findByLabelText("First partner");
  fireEvent.change(first, { target: { value: "  " } });
  fireEvent.change(screen.getByLabelText("Second partner"), {
    target: { value: "Alex" },
  });
  await click("Start a new plan");
  await screen.findByText("Enter both names to start.");
  fireEvent.change(first, { target: { value: " Jamie " } });
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("Quota exceeded");
  });
  await click("Start a new plan");
  await screen.findByText(/Could not create a browser plan/);
  expect(localStorage.getItem(key)).toBeNull();
  await click("Start a new plan");
  await screen.findByText("Jamie and Alex");
});
