import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addSongSuggestion,
  createCollaborativePlaylist,
  mergeSongs,
  voteForSong,
} from "wedding-planner-domain";
import { onRequest } from "../../../../../functions/api/wedding-plans/[[path]]";
import { refreshPlaylist } from "../application/playlist-api";

const env = {
  DEPLOYMENT_ENV: "production",
  WEDDING_PLANNER_API_URL: "https://weddings.example.test",
  WEDDING_ACCESS_CLIENT_ID: "test",
  WEDDING_ACCESS_CLIENT_SECRET: "test",
} as const;
const token = "guest-token-value-1234";
const guestId = "c5947a26-e5d8-48af-96cf-98ad9a44e724";
const sharing = {
  id: "playlist-public-id",
  guest_token: token,
  admin_token: "admin-token-value-1234",
  revision: 1,
  synced_song_ids: ["a", "b"],
};

afterEach(() => vi.unstubAllGlobals());

describe("playlist sharing", () => {
  it("forwards guest votes with only the invite and guest identity", async () => {
    const send = vi.fn(async (_req: Request) => Response.json({}));
    vi.stubGlobal("fetch", send);
    const request = new Request(
      "https://site.test/api/wedding-plans/v1/guest-playlists/party/votes",
      {
        method: "POST",
        body: '{"selected":true}',
        headers: {
          authorization: `Bearer ${token}`,
          "x-wedding-guest-id": guestId,
          cookie: "__Secure-wedding-planner.session_token=private",
          "cf-connecting-ip": "192.0.2.1",
          "x-wedding-source": "forged",
        },
      },
    );
    expect((await onRequest({ request, env })).status).toBe(200);
    const forwarded = send.mock.calls[0]?.[0];
    expect(forwarded?.url).toBe(
      "https://weddings.example.test/api/wedding-plans/v1/guest-playlists/party/votes",
    );
    expect(forwarded?.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(forwarded?.headers.get("x-wedding-guest-id")).toBe(guestId);
    expect(forwarded?.headers.get("x-wedding-source")).toBe("192.0.2.1");
    expect(forwarded?.headers.has("cookie")).toBe(false);
    expect(await forwarded?.json()).toEqual({ selected: true });
  });
  it("rejects query-string credentials before forwarding", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    for (const path of ["guest-playlists", "playlists"]) {
      const request = new Request(
        `https://site.test/api/wedding-plans/v1/${path}/party?token=value`,
      );
      expect((await onRequest({ request, env })).status).toBe(400);
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps pending local moderation and transfers late votes on a merged song", () => {
    const remote = createCollaborativePlaylist();
    for (const id of ["a", "b"])
      addSongSuggestion(remote, {
        id,
        title: id,
        artist: "Artist",
        contributor: { id, name: id },
      });
    const local = structuredClone(remote);
    local.sharing = sharing;
    mergeSongs(local, "a", "b");
    const song = local.songs[0];
    if (!song) throw new Error("Missing song");
    song.status = "approved";
    voteForSong(remote, "b", guestId, true);
    const refreshed = refreshPlaylist(local, {
      playlist: { ...remote, sharing: null },
      revision: 1,
    });
    expect(refreshed.songs).toHaveLength(1);
    expect(refreshed.songs[0]).toMatchObject({
      status: "approved",
      voter_ids: [guestId],
    });
    expect(refreshed.sharing?.merges).toEqual([{ source: "b", target: "a" }]);
  });
});
