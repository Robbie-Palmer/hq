import { z } from "zod";
import {
  collaborativePlaylistSchema,
  songSuggestionSchema,
} from "wedding-planner-domain";

export const playlistsPath = "/api/wedding-plans/v1/playlists";
export const guestPlaylistsPath = "/api/wedding-plans/v1/guest-playlists";
export const playlistIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const revision = z.int().positive().max(2147483647);
const id = z.string().trim().min(1).max(160);
export const publishedPlaylistSchema = collaborativePlaylistSchema
  .strict()
  .extend({
    title: z.string().trim().min(1).max(120),
    sharing: z.null().default(null),
  })
  .refine((playlist) => {
    const moments = new Set(playlist.moments.map((item) => item.id));
    return (
      moments.size === playlist.moments.length &&
      new Set(playlist.songs.map((item) => item.id)).size ===
        playlist.songs.length &&
      playlist.songs.every((song) => moments.has(song.moment_id))
    );
  }, "Playlist references must be unique and point to existing moments");
export const publicationSchema = z.strictObject({
  playlist: publishedPlaylistSchema,
  revision,
});
export const publishChangesSchema = z.strictObject({
  playlist: publishedPlaylistSchema,
  expectedRevision: revision,
  merges: z
    .array(z.strictObject({ source: id, target: id }))
    .max(500)
    .default([]),
});
export const suggestionSchema = z.strictObject({
  title: id,
  artist: id,
  moment_id: id,
  note: songSuggestionSchema.shape.note,
  service_url: songSuggestionSchema.shape.service_url,
  contributor: z.strictObject({ name: z.string().trim().min(1).max(80) }),
});
export const voteSchema = z.strictObject({
  song_id: id,
  selected: z.boolean(),
});
