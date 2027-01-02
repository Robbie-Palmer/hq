import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  createCollaborativePlaylist,
  addSongSuggestion,
  voteForSong,
} from "wedding-planner-domain";
import {
  createPlaylistRepository,
  createWeddingPlannerDb,
  weddingPlaylist,
  playlistVote,
  playlistRate,
  user,
} from "../src";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Use the disposable database task");
const { db, client } = createWeddingPlannerDb(url);
const playlists = createPlaylistRepository(db);
const ownerId = crypto.randomUUID();
const guestTokenHash = "a".repeat(64);
const adminTokenHash = "b".repeat(64);
const key = crypto.randomUUID();
beforeAll(async () => {
  await db
    .insert(user)
    .values({
      id: ownerId,
      email: `${ownerId}@example.test`,
      emailVerified: true,
      name: "Test host",
    });
});
afterAll(async () => {
  await db.delete(weddingPlaylist).where(eq(weddingPlaylist.ownerId, ownerId));
  await db.delete(user).where(eq(user.id, ownerId));
  await db.delete(playlistRate).where(eq(playlistRate.key, key));
  await client.end({ timeout: 5 });
});

it("stores one vote per guest and rejects duplicate publication IDs", async () => {
  const playlist = createCollaborativePlaylist();
  addSongSuggestion(playlist, {
    id: "track",
    title: "Title",
    artist: "Artist",
    contributor: { id: "guest", name: "Test" },
  });
  voteForSong(playlist, "track", "guest", true);
  voteForSong(playlist, "track", "guest", true);
  const record = {
    ownerId,
    guestTokenHash,
    adminTokenHash,
    playlist,
    id: crypto.randomUUID(),
  };
  await playlists.create(record);
  await expect(playlists.create(record)).rejects.toThrow();
  const loaded = await playlists.owner({
    id: record.id,
    ownerId,
    adminTokenHash,
  });
  expect(loaded).toEqual({ playlist, revision: 1 });
  expect(
    await db
      .select()
      .from(playlistVote)
      .where(eq(playlistVote.playlistId, record.id)),
  ).toHaveLength(1);
  const view = await playlists.guest({
    id: record.id,
    guestTokenHash,
    guestId: "guest",
  });
  expect(view.songs[0]).toMatchObject({ vote_count: 1, voted_by_you: true });
});

it("atomically bounds burst traffic even when calls overlap", async () => {
  const accepted = await Promise.all(
    Array.from({ length: 12 }, () => playlists.allow(key, 5)),
  );
  expect(accepted.filter(Boolean)).toHaveLength(5);
});

async function publish(playlist = createCollaborativePlaylist()) {
  const id = crypto.randomUUID();
  await playlists.create({
    id,
    ownerId,
    guestTokenHash,
    adminTokenHash,
    playlist,
  });
  return {
    host: { id, ownerId, adminTokenHash },
    guest: { id, guestTokenHash, guestId: crypto.randomUUID() },
  };
}

function suggestion(id: string, moment = "reception") {
  return {
    kind: "suggest" as const,
    song: {
      id,
      title: `Track ${id}`,
      artist: "Artist",
      moment_id: moment,
      contributor: { id: "ignored", name: "Casey" },
    },
  };
}

it("preserves guest contributions and votes during moderation and rolls back invalid changes", async () => {
  const { host, guest } = await publish();
  await expect(
    playlists.owner({ ...host, adminTokenHash: guestTokenHash }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    playlists.guest(guest, suggestion("hidden", "first-dance")),
  ).rejects.toMatchObject({ status: 400 });
  await playlists.guest(guest, suggestion("one"));
  const { playlist, revision } = await playlists.owner(host);
  expect(playlist.songs[0]?.contributors).toEqual([
    { id: guest.guestId, name: "Casey" },
  ]);
  const vote = { kind: "vote" as const, songId: "one", selected: true };
  await playlists.guest(guest, vote);
  await playlists.guest(guest, suggestion("two"));
  const changes = { expectedRevision: revision, playlist, merges: [] };
  await expect(
    playlists.owner(host, {
      ...changes,
      merges: [{ source: "missing", target: "one" }],
    }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    playlists.owner(host, {
      ...changes,
      playlist: { ...playlist, moments: [] },
    }),
  ).rejects.toMatchObject({ status: 400 });
  playlist.title = "Updated";
  const published = await playlists.owner(host, changes);
  expect(published.revision).toBe(2);
  expect(published.playlist.songs.map((song) => song.id)).toEqual([
    "one",
    "two",
  ]);
  await expect(playlists.owner(host, changes)).rejects.toMatchObject({
    status: 409,
  });
  expect(await playlists.owner(host)).toEqual(published);
  const reread = await playlists.guest(guest);
  expect(reread.songs[0]).toMatchObject({ vote_count: 1, voted_by_you: true });
  await playlists.guest(guest, { ...vote, selected: false });
  expect((await playlists.guest(guest)).songs[0]?.vote_count).toBe(0);
  await expect(
    playlists.guest(guest, { ...vote, songId: "missing" }),
  ).rejects.toMatchObject({ status: 404 });
});

it("applies the suggestion limit to the guest ID instead of the submitted contributor ID", async () => {
  const playlist = createCollaborativePlaylist();
  for (let i = 0; i < 20; i++)
    addSongSuggestion(playlist, suggestion(String(i)).song);
  const { guest } = await publish(playlist);
  await expect(
    playlists.guest({ ...guest, guestId: "ignored" }, suggestion("extra")),
  ).rejects.toMatchObject({ status: 429 });
  const allowed = await playlists.guest(guest, suggestion("extra"));
  expect(allowed.songs).toHaveLength(21);
});
