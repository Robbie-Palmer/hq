import { and, eq, lt, sql } from "drizzle-orm";
import {
  type CollaborativePlaylist,
  type SongSuggestion,
  applyPlaylistChanges,
  guestPlaylist,
  addSongSuggestion,
  voteForSong,
  type NewSongSuggestion,
  collaborativePlaylistSchema,
} from "wedding-planner-domain";
import type { WeddingPlannerDb } from "./connection";
import {
  playlistSong,
  playlistVote,
  playlistRate,
  weddingPlaylist,
} from "./playlist-schema";

type Tx = Parameters<Parameters<WeddingPlannerDb["transaction"]>[0]>[0];
type Row = typeof weddingPlaylist.$inferSelect;
export type PlaylistRecord = Pick<
  Row,
  "id" | "ownerId" | "guestTokenHash" | "adminTokenHash"
> & { playlist: CollaborativePlaylist };
type Owner = Pick<Row, "id" | "ownerId" | "adminTokenHash">;
type Guest = Pick<Row, "id" | "guestTokenHash"> & { guestId: string };
type GuestAction =
  | { kind: "suggest"; song: NewSongSuggestion }
  | { kind: "vote"; songId: string; selected: boolean };
export class PlaylistError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429,
    message: string,
  ) {
    super(message);
  }
}

function songRow(playlistId: string, song: SongSuggestion, position: number) {
  const { id, voter_ids: _, ...details } = song;
  return { playlistId, id, position, details };
}
async function writeSongs(tx: Tx, playlistId: string, songs: SongSuggestion[]) {
  if (!songs.length) return;
  await tx
    .insert(playlistSong)
    .values(songs.map((song, i) => songRow(playlistId, song, i)));
  const votes = songs.flatMap((song) =>
    [...new Set(song.voter_ids)].map((voterId) => ({
      playlistId,
      songId: song.id,
      voterId,
    })),
  );
  for (let i = 0; i < votes.length; i += 1000)
    await tx.insert(playlistVote).values(votes.slice(i, i + 1000));
}

async function insert(tx: Tx, { playlist, ...row }: PlaylistRecord) {
  const { title, moments, songs } = collaborativePlaylistSchema.parse(playlist);
  await tx.insert(weddingPlaylist).values({ ...row, title, moments });
  await writeSongs(tx, row.id, songs);
}

async function readSongs(tx: Tx, row: Row) {
  const songs = await tx
    .select()
    .from(playlistSong)
    .where(eq(playlistSong.playlistId, row.id))
    .orderBy(playlistSong.position);
  const votes = await tx
    .select()
    .from(playlistVote)
    .where(eq(playlistVote.playlistId, row.id))
    .orderBy(playlistVote.voterId);
  const voters = new Map<string, string[]>();
  for (const { songId, voterId } of votes) {
    const list = voters.get(songId) ?? [];
    list.push(voterId);
    voters.set(songId, list);
  }
  return collaborativePlaylistSchema.parse({
    title: row.title,
    moments: row.moments,
    songs: songs.map(({ id, details }) => ({
      ...details,
      id,
      voter_ids: voters.get(id) ?? [],
    })),
  });
}

// All writers lock the same parent before reading any child rows. Guest
// activity never invalidates the owner's moderation revision.
async function authorizedRow(tx: Tx, access: Owner | Guest, write: boolean) {
  const test =
    "ownerId" in access
      ? and(
          eq(weddingPlaylist.ownerId, access.ownerId),
          eq(weddingPlaylist.adminTokenHash, access.adminTokenHash),
        )
      : eq(weddingPlaylist.guestTokenHash, access.guestTokenHash);
  const [row] = await tx
    .select()
    .from(weddingPlaylist)
    .where(and(eq(weddingPlaylist.id, access.id), test))
    .for(write ? "update" : "share");
  if (!row)
    throw new PlaylistError(
      403,
      "This playlist link is invalid or has been replaced.",
    );
  return row;
}

async function suggest(
  tx: Tx,
  playlistId: string,
  playlist: CollaborativePlaylist,
  song: NewSongSuggestion,
) {
  if (!playlist.moments.some((m) => m.id === song.moment_id && !m.private))
    throw new PlaylistError(400, "Choose a public moment.");
  const count = playlist.songs.filter((s) =>
    s.contributors.some((c) => c.id === song.contributor.id),
  ).length;
  if (count >= 20)
    throw new PlaylistError(
      429,
      "You have reached the 20-song suggestion limit.",
    );
  const added = addSongSuggestion(playlist, song);
  const row = songRow(playlistId, added, playlist.songs.indexOf(added));
  await tx
    .insert(playlistSong)
    .values(row)
    .onConflictDoUpdate({
      target: [playlistSong.playlistId, playlistSong.id],
      set: { details: row.details },
    });
}

async function vote(
  tx: Tx,
  access: Guest,
  playlist: CollaborativePlaylist,
  songId: string,
  selected: boolean,
) {
  if (!guestPlaylist(playlist).songs.some((song) => song.id === songId))
    throw new PlaylistError(404, "That song is no longer available.");
  const row = { playlistId: access.id, songId, voterId: access.guestId };
  if (selected) await tx.insert(playlistVote).values(row).onConflictDoNothing();
  else
    await tx
      .delete(playlistVote)
      .where(
        and(
          eq(playlistVote.playlistId, access.id),
          eq(playlistVote.songId, songId),
          eq(playlistVote.voterId, access.guestId),
        ),
      );
  voteForSong(playlist, songId, access.guestId, selected);
}

type Changes = {
  playlist: CollaborativePlaylist;
  expectedRevision: number;
  merges: { source: string; target: string }[];
};
function merge(current: CollaborativePlaylist, changes: Changes) {
  try {
    const next = applyPlaylistChanges(
      current,
      changes.playlist,
      changes.merges,
    );
    if (
      next.songs.some(
        (song) => !next.moments.some((moment) => moment.id === song.moment_id),
      )
    )
      throw new Error();
    return next;
  } catch {
    throw new PlaylistError(400, "Check the song merges and playlist moments.");
  }
}

export function createPlaylistRepository(db: WeddingPlannerDb) {
  return {
    create: (row: PlaylistRecord) => db.transaction((tx) => insert(tx, row)),
    owner: (access: Owner, changes?: Changes) =>
      db.transaction(async (tx) => {
        const row = await authorizedRow(tx, access, !!changes);
        if (changes && changes.expectedRevision !== row.revision)
          throw new PlaylistError(
            409,
            "Another editor published changes. Export a backup before refreshing.",
          );
        const current = await readSongs(tx, row);
        if (!changes) return { playlist: current, revision: row.revision };
        const playlist = merge(current, changes);
        const revision = row.revision + 1;
        await tx
          .update(weddingPlaylist)
          .set({
            title: playlist.title,
            moments: playlist.moments,
            revision,
            updatedAt: new Date(),
          })
          .where(eq(weddingPlaylist.id, row.id));
        await tx
          .delete(playlistSong)
          .where(eq(playlistSong.playlistId, row.id));
        await writeSongs(tx, row.id, playlist.songs);
        return { playlist, revision };
      }),
    guest: (access: Guest, action?: GuestAction) =>
      db.transaction(async (tx) => {
        const row = await authorizedRow(tx, access, !!action);
        const playlist = await readSongs(tx, row);
        if (action?.kind === "suggest")
          await suggest(tx, row.id, playlist, {
            ...action.song,
            contributor: { ...action.song.contributor, id: access.guestId },
          });
        if (action?.kind === "vote")
          await vote(tx, access, playlist, action.songId, action.selected);
        return guestPlaylist(playlist, access.guestId);
      }),
    async allow(key: string, limit: number) {
      const span = 600_000;
      const windowStart = new Date(Math.floor(Date.now() / span) * span);
      await db
        .delete(playlistRate)
        .where(lt(playlistRate.windowStart, windowStart));
      const [row] = await db
        .insert(playlistRate)
        .values({ key, windowStart, count: 1 })
        .onConflictDoUpdate({
          target: playlistRate.key,
          set: { count: sql`${playlistRate.count}+1` },
          setWhere: lt(playlistRate.count, limit),
        })
        .returning({ count: playlistRate.count });
      return !!row;
    },
  };
}
export type PlaylistRepository = ReturnType<typeof createPlaylistRepository>;
