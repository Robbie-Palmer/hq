import { env, exports } from "cloudflare:workers";
import { it, expect } from "vitest";
import {
  guestPlaylistsPath,
  playlistsPath,
  publicationSchema,
} from "wedding-planner-contracts";
import {
  addSongSuggestion,
  createCollaborativePlaylist,
  guestPlaylistSchema,
  playlistSharingSchema,
} from "wedding-planner-domain";
import { signUp } from "./session";

function send(
  path: string,
  method = "GET",
  body?: object,
  token = "",
  guest = "",
  cookie = "",
) {
  return exports.default.fetch(new URL(path, env.BETTER_AUTH_URL), {
    method,
    headers: {
      "content-type": "application/json",
      origin: env.BETTER_AUTH_URL,
      cookie,
      authorization: `Bearer ${token}`,
      "x-wedding-guest-id": guest,
      "cf-connecting-ip": "192.0.2.14",
    },
    body: JSON.stringify(body),
  });
}

it("isolates the host, guest projections, moderation and concurrent votes", async () => {
  const initial = createCollaborativePlaylist("Test celebration");
  addSongSuggestion(initial, {
    id: "private",
    title: "Secret speech",
    artist: "Host",
    moment_id: "first-dance",
    contributor: { name: "Host", id: "host" },
  });
  expect((await send(playlistsPath, "POST", initial)).status).toBe(401);
  const { cookie } = await signUp();
  const other = await signUp();
  const created = await send(playlistsPath, "POST", initial, "", "", cookie);
  expect(created.status).toBe(201);
  const {
    id,
    admin_token: admin,
    guest_token: invite,
  } = playlistSharingSchema.parse(await created.json());
  const host = `${playlistsPath}/${id}`;
  const publicPath = `${guestPlaylistsPath}/${id}`;
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const read = async () =>
    publicationSchema.parse(
      await (await send(host, "GET", undefined, admin, "", cookie)).json(),
    );
  const guest = (guestId: string, action = "", body?: object) =>
    send(publicPath + action, body ? "POST" : "GET", body, invite, guestId);
  expect(
    (await send(host, "GET", undefined, admin, "", other.cookie)).status,
  ).toBe(403);
  expect((await send(host, "GET", undefined, invite, "", cookie)).status).toBe(
    403,
  );
  expect((await send(host, "GET", undefined, admin)).status).toBe(401);
  expect(
    (await send(publicPath, "GET", undefined, admin, a, cookie)).status,
  ).toBe(403);
  expect((await guest("not-a-uuid")).status).toBe(400);
  const suggestion = {
    title: "Fictional song",
    artist: "Artist",
    moment_id: "reception",
    contributor: { name: "Casey" },
  };
  expect(
    (
      await guest(a, "/suggestions", {
        ...suggestion,
        moment_id: "first-dance",
      })
    ).status,
  ).toBe(400);
  expect(
    (await guest(a, "/votes", { song_id: "private", selected: true })).status,
  ).toBe(404);
  const writes = await Promise.all([
    guest(a, "/suggestions", suggestion),
    guest(b, "/suggestions", {
      ...suggestion,
      title: "Fictional SONG!",
      contributor: { name: "Sam" },
    }),
  ]);
  expect(writes.map((x) => x.status)).toEqual([201, 201]);
  const first = await read();
  expect(first.playlist.songs).toHaveLength(2);
  const song = first.playlist.songs[1];
  if (!song) throw new Error("Missing suggestion");
  expect(song.contributors).toHaveLength(2);
  song.status = "approved";
  const publish = () =>
    send(
      host,
      "PUT",
      { playlist: first.playlist, expectedRevision: first.revision },
      admin,
      "",
      cookie,
    );
  const vote = (guestId: string, selected = true) =>
    guest(guestId, "/votes", { song_id: song.id, selected });
  const race = await Promise.all([
    vote(a),
    vote(b),
    vote(a),
    publish(),
    publish(),
    guest(a, "/suggestions", { ...suggestion, title: "Different song" }),
  ]);
  expect(race.map((r) => r.status).sort()).toEqual([
    200, 200, 200, 200, 201, 409,
  ]);
  const after = await read();
  expect(after.revision).toBe(2);
  expect(after.playlist.songs).toHaveLength(3);
  expect(after.playlist.songs[1]?.status).toBe("approved");
  const response = await guest(a);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const view = guestPlaylistSchema.parse(await response.json());
  expect(view.songs[0]).toMatchObject({ vote_count: 2, voted_by_you: true });
  for (const secret of [admin, invite, a, b, "Secret speech", "first-dance"])
    expect(JSON.stringify(view)).not.toContain(secret);
  await vote(a, false);
  const unvoted = guestPlaylistSchema.parse(await (await guest(a)).json());
  expect(unvoted.songs[0]).toMatchObject({
    vote_count: 1,
    voted_by_you: false,
  });
});
