import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authPath,
  guestPlaylistsPath,
  planPath,
  playlistsPath,
  snapshotSchema,
} from "wedding-planner-contracts";
import {
  WeddingPlanAlreadyExistsError,
  WeddingPlanConflictError,
  WeddingPlanNotFoundError,
} from "wedding-planner-data";
import {
  addSongSuggestion,
  createCollaborativePlaylist,
  guestPlaylist,
  parseWeddingPlan,
  playlistSharingSchema,
} from "wedding-planner-domain";
import { createRuntime } from "../src/runtime";

// Keep the real HTTP middleware, validation and access policy. Stub the
// external session and storage boundaries to exercise production failure modes.
const store = vi.hoisted(() => ({
  plans: { load: vi.fn(), create: vi.fn(), update: vi.fn() },
  playlists: {
    create: vi.fn(),
    guest: vi.fn(),
    owner: vi.fn(),
    allow: vi.fn(),
  },
  getSession: vi.fn(),
  handler: vi.fn(),
  end: vi.fn(),
  where: vi.fn(),
}));
vi.mock("better-auth", () => ({
  betterAuth: () => ({
    api: { getSession: store.getSession },
    handler: store.handler,
  }),
}));
vi.mock("wedding-planner-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wedding-planner-data")>()),
  createWeddingPlannerDb: () => ({
    client: { end: store.end },
    db: { select: () => ({ from: () => ({ where: store.where }) }) },
  }),
  createWeddingPlanRepository: () => store.plans,
  createPlaylistRepository: () => store.playlists,
}));

const app = createRuntime();
const origin = "https://planner.example.test";
const env = {
  DEPLOYMENT_ENV: "production",
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: "synthetic-test-only",
  GOOGLE_CLIENT_ID: "test",
  GOOGLE_CLIENT_SECRET: "test",
  WEDDING_ALLOWED_EMAILS: '["host@example.test"]',
  HYPERDRIVE: { connectionString: "postgres://example.test" },
};
const user = { id: "host", email: "host@example.test", emailVerified: true };
const plan = parseWeddingPlan({
  version: 2,
  hosts: ["Sam"],
  guests: [],
  seating: { top_table_capacity: 2, table_capacities: [8] },
});
const stored = {
  id: crypto.randomUUID(),
  plan,
  revision: 1,
  updatedAt: new Date(),
};
const create = { plan, expectedEmail: user.email };
const replace = { plan, expectedRevision: 1, id: stored.id };
const guestId = crypto.randomUUID();

function send(
  path: string,
  method = "GET",
  body?: object,
  headers: Record<string, string> = {},
) {
  return app.request(
    path,
    {
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    env,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  store.getSession.mockResolvedValue({ user });
  store.playlists.allow.mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());

describe("production plan requests", () => {
  it("exposes only the planner's auth routes", async () => {
    for (const path of [
      "get-access-token",
      "refresh-token",
      "link-social",
      "update-user",
    ]) {
      expect((await send(`${authPath}/${path}`, "POST", {})).status).toBe(404);
    }
    expect(store.handler).not.toHaveBeenCalled();
    store.handler.mockResolvedValueOnce(
      Response.json({ url: "https://accounts.google.com/" }),
    );
    expect((await send(`${authPath}/sign-in/social`, "POST", {})).status).toBe(
      200,
    );
    expect(store.handler).toHaveBeenCalledOnce();
  });

  it.each([
    [302, "/wedding-planner/readiness", "complete"],
    [302, "/error?error_description=private", "retry"],
    [403, "", "denied"],
    [500, "", "retry"],
  ] as const)(
    "returns the owner to Readiness after a %i callback to %s",
    async (status, path, result) => {
      store.handler.mockResolvedValueOnce(
        new Response("private", {
          status,
          headers: {
            location: origin + path,
            "set-cookie": "synthetic=private",
          },
        }),
      );
      const response = await send(`${authPath}/callback/google`);
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(
        `${origin}/wedding-planner/readiness?signIn=${result}`,
      );
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.has("set-cookie")).toBe(result === "complete");
      expect(await response.text()).toBe("");
    },
  );

  it("serves health independently and closes connections even when sign-in is misconfigured", async () => {
    expect(await (await app.request("/health")).json()).toEqual({
      status: "ok",
    });
    expect(store.end).not.toHaveBeenCalled();
    const response = await app.request(
      planPath,
      {},
      { ...env, GOOGLE_CLIENT_ID: "" },
    );
    expect(response.status).toBe(503);
    expect(store.end).toHaveBeenCalledOnce();
    store.handler.mockResolvedValue(Response.json({ session: null }));
    expect(await (await send(`${authPath}/get-session`)).json()).toEqual({
      session: null,
    });
    expect(store.getSession).not.toHaveBeenCalled();
  });

  it("rejects a foreign origin, a missing session, an unverified address and an account switch before writing", async () => {
    expect(
      (
        await send(planPath, "POST", create, {
          origin: "https://other.example.test",
        })
      ).status,
    ).toBe(403);
    expect(store.getSession).not.toHaveBeenCalled();
    store.getSession
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ user: { ...user, emailVerified: false } });
    expect((await send(planPath)).status).toBe(401);
    expect((await send(planPath)).status).toBe(403);
    expect(
      (
        await send(planPath, "POST", {
          ...create,
          expectedEmail: "different@example.test",
        })
      ).status,
    ).toBe(403);
    expect(store.plans.create).not.toHaveBeenCalled();
    expect(store.plans.load).not.toHaveBeenCalled();
    expect(store.end).toHaveBeenCalledTimes(4);
  });

  it("binds every read and write to the current owner and preserves the client revision", async () => {
    store.plans.load.mockResolvedValueOnce(null).mockResolvedValueOnce(stored);
    const absent = await send(planPath);
    expect(absent.status).toBe(404);
    expect(await absent.json()).toEqual({
      error: { code: "plan_missing" },
      ownerEmail: user.email,
    });
    store.plans.create.mockResolvedValue(stored);
    const created = await send(planPath, "POST", create);
    expect(created.status).toBe(201);
    expect(store.plans.create).toHaveBeenCalledWith(user.id, plan);
    const read = await send(planPath);
    expect(store.plans.load).toHaveBeenCalledWith(user.id);
    expect(await read.json()).toEqual(await created.json());
    store.plans.update.mockResolvedValue({ ...stored, revision: 2 });
    const updated = await send(planPath, "PUT", replace);
    expect(snapshotSchema.parse(await updated.json()).revision).toBe(2);
    expect(store.plans.update).toHaveBeenCalledWith(
      user.id,
      1,
      plan,
      stored.id,
    );
    expect(updated.headers.get("cache-control")).toContain("no-store");
  });

  it("rejects invalid references, malformed JSON and unexpected ownership fields", async () => {
    const invalid = {
      ...plan,
      guests: [{ id: "a", name: "A", plus_one_of_guest_id: "missing" }],
    };
    expect(
      (await send(planPath, "POST", { ...create, plan: invalid })).status,
    ).toBe(400);
    expect(
      (await send(planPath, "POST", { ...create, ownerId: "other" })).status,
    ).toBe(400);
    const malformed = await app.request(
      planPath,
      {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: "{",
      },
      env,
    );
    expect(malformed.status).toBe(400);
    expect(store.plans.create).not.toHaveBeenCalled();
  });

  it("distinguishes duplicates, stale writes and missing records without disclosing data", async () => {
    store.plans.create.mockRejectedValue(
      new WeddingPlanAlreadyExistsError(user.id),
    );
    store.plans.update
      .mockRejectedValueOnce(new WeddingPlanConflictError(user.id, 1, 2))
      .mockRejectedValueOnce(new WeddingPlanNotFoundError(user.id));
    expect((await send(planPath, "POST", create)).status).toBe(409);
    expect((await send(planPath, "PUT", replace)).status).toBe(409);
    expect((await send(planPath, "PUT", replace)).status).toBe(404);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    store.plans.load.mockRejectedValue(new Error("confidential guest name"));
    const failed = await send(planPath);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: { code: "internal_error" } });
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({ event: "wedding_request_failed", status: 500 }),
    );
    expect(store.end).toHaveBeenCalledTimes(4);
  });
});

describe("playlist requests", () => {
  const playlist = createCollaborativePlaylist();
  addSongSuggestion(playlist, {
    id: "track",
    title: "Title",
    artist: "Artist",
    contributor: { id: "host", name: "Host" },
  });
  const guestPath = `${guestPlaylistsPath}/party`;
  const headers = {
    authorization: `Bearer ${crypto.randomUUID()}`,
    "x-wedding-guest-id": guestId,
  };
  const vote = { song_id: "track", selected: false };

  it("issues independent links and only passes token hashes to the repository", async () => {
    const created = await send(playlistsPath, "POST", playlist, {
      "x-wedding-source": "source",
    });
    expect(created.status).toBe(201);
    const share = playlistSharingSchema.parse(await created.json());
    expect(share.admin_token).not.toBe(share.guest_token);
    expect(share.synced_song_ids).toEqual(["track"]);
    const record = store.playlists.create.mock.calls[0]?.[0];
    expect(record).toEqual({
      id: share.id,
      ownerId: user.id,
      playlist,
      adminTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      guestTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const path = `${playlistsPath}/${share.id}`;
    const auth = { authorization: `Bearer ${share.admin_token}` };
    const access = {
      id: share.id,
      ownerId: user.id,
      adminTokenHash: record.adminTokenHash,
    };
    store.playlists.owner.mockResolvedValue({ playlist, revision: 1 });
    expect((await send(path, "GET", undefined, auth)).status).toBe(200);
    expect(store.playlists.owner).toHaveBeenCalledWith(access);
    expect(
      (await send(path, "PUT", { playlist, expectedRevision: 1 }, auth)).status,
    ).toBe(200);
    expect(store.playlists.owner).toHaveBeenCalledWith(access, {
      playlist,
      expectedRevision: 1,
      merges: [],
    });
    store.playlists.guest.mockResolvedValue(guestPlaylist(playlist));
    await send(`${guestPlaylistsPath}/${share.id}`, "GET", undefined, {
      ...headers,
      authorization: `Bearer ${share.guest_token}`,
    });
    expect(store.playlists.guest).toHaveBeenCalledWith({
      id: share.id,
      guestId,
      guestTokenHash: record.guestTokenHash,
    });
  });

  it("attributes suggestions and votes to the guest without opening an owner session", async () => {
    store.playlists.guest.mockResolvedValue(guestPlaylist(playlist));
    const suggestion = {
      title: "New title",
      artist: "Artist",
      moment_id: "reception",
      contributor: { name: "Casey" },
    };
    const response = await send(
      `${guestPath}/suggestions`,
      "POST",
      suggestion,
      { ...headers, "cf-connecting-ip": "192.0.2.1" },
    );
    expect(response.status).toBe(201);
    expect(store.playlists.guest).toHaveBeenCalledWith(
      expect.objectContaining({ guestId }),
      {
        kind: "suggest",
        song: expect.objectContaining({
          contributor: { name: "Casey", id: guestId },
        }),
      },
    );
    expect(
      (await send(`${guestPath}/votes`, "POST", vote, headers)).status,
    ).toBe(200);
    expect(store.playlists.guest).toHaveBeenLastCalledWith(
      expect.objectContaining({ guestId }),
      { kind: "vote", songId: "track", selected: false },
    );
    expect(store.playlists.allow).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      30,
    );
    expect(store.playlists.allow).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      120,
    );
    expect(store.getSession).not.toHaveBeenCalled();
  });

  it("rejects missing credentials and throttled votes before changing the playlist", async () => {
    const denied = await send(guestPath, "GET", undefined, {
      "x-wedding-guest-id": guestId,
    });
    expect(denied.status).toBe(403);
    store.playlists.allow.mockResolvedValue(false);
    const limited = await send(`${guestPath}/votes`, "POST", vote, headers);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      error: { code: "rate_limited" },
    });
    expect(store.playlists.guest).not.toHaveBeenCalled();
  });
});

describe("shared plan scope", () => {
  const partner = { ...user, id: "ash", email: "ash@example.test" };
  const other = { ...user, id: "other", email: "other@example.test" };
  const shared = {
    ...env,
    WEDDING_ALLOWED_EMAILS: JSON.stringify([
      partner.email,
      other.email,
      user.email,
    ]),
    WEDDING_SHARED_PLAN: JSON.stringify({
      owner: user.email.toUpperCase(),
      partner: partner.email,
    }),
  };

  it("labels the owner's plan without exposing the partner address or sharing with other approved users", async () => {
    store.plans.load.mockResolvedValue(stored);
    const response = await app.request(planPath, {}, shared);
    expect(response.headers.get("X-Wedding-Plan-Access")).toBe("shared");
    expect(await response.text()).not.toContain(partner.email);
    expect(store.plans.load).toHaveBeenCalledWith(user.id);
    store.getSession.mockResolvedValue({ user: other });
    expect(
      (await app.request(planPath, {}, shared)).headers.has(
        "X-Wedding-Plan-Access",
      ),
    ).toBe(false);
    expect(store.plans.load).toHaveBeenLastCalledWith(other.id);
  });

  it("never falls back to a separate plan before the owner signs in", async () => {
    store.getSession.mockResolvedValue({ user: partner });
    store.where
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: user.id }]);
    const pending = await app.request(planPath, {}, shared);
    expect(pending.status).toBe(403);
    expect(pending.headers.get("X-Wedding-Plan-Access")).toBe("owner-pending");
    expect(store.plans.load).not.toHaveBeenCalled();
    const missing = await app.request(planPath, {}, shared);
    expect(await missing.json()).toMatchObject({ ownerEmail: partner.email });
    expect(store.plans.load).toHaveBeenCalledWith(user.id);
    expect(missing.headers.get("X-Wedding-Plan-Access")).toBe("shared");
  });

  it("denies access after owner removal and rejects invalid pairings", async () => {
    store.getSession.mockResolvedValue({ user: partner });
    expect(
      (
        await app.request(
          planPath,
          {},
          {
            ...shared,
            WEDDING_ALLOWED_EMAILS: JSON.stringify([partner.email]),
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          planPath,
          {},
          {
            ...shared,
            WEDDING_SHARED_PLAN: JSON.stringify({
              owner: partner.email,
              partner: partner.email,
            }),
          },
        )
      ).status,
    ).toBe(403);
    expect(store.plans.load).not.toHaveBeenCalled();
  });
});
