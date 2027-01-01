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
