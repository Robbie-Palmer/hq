import { afterEach, describe, expect, it, vi } from "vitest";
import { planPath } from "wedding-planner-contracts";
import { createSampleWeddingPlan } from "../application/sample-plan";
import {
  checkServerPlan,
  copyToServer,
  rememberServerPlan,
  resumeServerPlan,
  serverRepository,
} from "../application/server-plan";

const initial = {
  id: "82165b61-f696-4139-a84e-b434272b03a7",
  plan: createSampleWeddingPlan(),
  updatedAt: "2026-12-22T10:00:00.000Z",
  revision: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("server plan transfer", () => {
  it("only offers creation for an explicit missing plan and never changes browser data", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response("Not configured", { status: 404 }))
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "plan_missing" }, ownerEmail: "owner@example.test" },
          { status: 404 },
        ),
      )
      .mockResolvedValueOnce(Response.json(initial, { status: 201 }));
    vi.stubGlobal("fetch", send);
    await expect(checkServerPlan()).rejects.toMatchObject({ status: 404 });
    await expect(checkServerPlan()).resolves.toEqual({
      plan: null,
      ownerEmail: "owner@example.test",
    });
    expect(send).toHaveBeenCalledTimes(2);
    await expect(
      copyToServer(initial.plan, "owner@example.test"),
    ).resolves.toEqual(initial);
    expect(send).toHaveBeenLastCalledWith(
      planPath,
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({
          plan: initial.plan,
          expectedEmail: "owner@example.test",
        }),
      }),
    );
    expect(sessionStorage.length).toBe(0);
  });

  it("retains the last acknowledged revision after a conflict", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...initial, revision: 2 }))
      .mockResolvedValueOnce(
        new Response("sensitive database details", { status: 409 }),
      );
    vi.stubGlobal("fetch", send);
    const plans = serverRepository(initial);
    await plans.save(initial.plan);
    const changed = { ...initial.plan, hosts: ["Taylor"] };
    await expect(plans.save(changed)).rejects.toThrow(/Export your changes/);
    expect(send).toHaveBeenLastCalledWith(
      planPath,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          id: initial.id,
          expectedRevision: 2,
          plan: changed,
        }),
      }),
    );
    await expect(plans.load()).resolves.toEqual(initial.plan);
  });

  it("resumes only the selected plan and forgets it on rollback", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(
        Response.json({ ...initial, id: crypto.randomUUID() }),
      );
    vi.stubGlobal("fetch", send);
    await expect(resumeServerPlan()).resolves.toBeNull();
    rememberServerPlan(initial.id);
    expect(Object.values(sessionStorage)).toEqual([initial.id]);
    await expect(resumeServerPlan()).resolves.toEqual(initial);
    await expect(resumeServerPlan()).rejects.toMatchObject({ status: 404 });
    rememberServerPlan(null);
    await expect(resumeServerPlan()).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("fails closed when a response is unreadable or storage is offline", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ ...initial, plan: { version: 1 } }),
        )
        .mockRejectedValueOnce(new Error("secret upstream URL")),
    );
    await expect(checkServerPlan()).rejects.toMatchObject({ status: 503 });
    await expect(checkServerPlan()).rejects.toThrow(/unavailable/);
  });
});
