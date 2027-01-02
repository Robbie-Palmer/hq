import { afterEach, describe, expect, it, vi } from "vitest";
import { planPath } from "wedding-planner-contracts";
import { createSampleWeddingPlan } from "../application/sample-plan";
import { checkServerPlan, serverRepository } from "../application/server-plan";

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

describe("authenticated plan repository", () => {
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
    const empty = await checkServerPlan();
    expect(empty).toEqual({
      plan: null,
      shared: false,
      ownerEmail: "owner@example.test",
    });
    expect(send).toHaveBeenCalledTimes(2);
    const plans = serverRepository(empty, vi.fn());
    await plans.save(initial.plan);
    expect(await plans.load()).toEqual(initial.plan);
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
    const plans = serverRepository(initial, vi.fn());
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

  it("does not treat an account change or a failed creation as a saved plan", async () => {
    const lost = vi.fn();
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", send);
    const plans = serverRepository(
      { plan: null, ownerEmail: "owner@example.test" },
      lost,
    );
    await expect(plans.save(initial.plan)).rejects.toMatchObject({
      status: 403,
    });
    expect(lost).toHaveBeenCalledOnce();
    expect(await plans.load()).toBeNull();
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
