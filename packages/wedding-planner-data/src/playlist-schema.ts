import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { PlaylistMoment, SongSuggestion } from "wedding-planner-domain";
import { user } from "./auth-schema";

export const weddingPlaylist = pgTable(
  "wedding_playlist",
  {
    id: text().primaryKey(),
    ownerId: text()
      .notNull()
      .references(() => user.id),
    title: text().notNull(),
    moments: jsonb().$type<PlaylistMoment[]>().notNull(),
    guestTokenHash: text().notNull(),
    adminTokenHash: text().notNull(),
    revision: integer().notNull().default(1),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("wedding_playlist_owner_idx").on(t.ownerId),
    check("wedding_playlist_revision_positive", sql`${t.revision} > 0`),
  ],
);

export const playlistSong = pgTable(
  "wedding_playlist_song",
  {
    playlistId: text()
      .notNull()
      .references(() => weddingPlaylist.id, { onDelete: "cascade" }),
    id: text().notNull(),
    position: integer().notNull(),
    details: jsonb()
      .$type<Omit<SongSuggestion, "id" | "voter_ids">>()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.playlistId, t.id] })],
);

export const playlistVote = pgTable(
  "wedding_playlist_vote",
  {
    playlistId: text().notNull(),
    songId: text().notNull(),
    voterId: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.playlistId, t.songId, t.voterId] }),
    foreignKey({
      name: "wedding_playlist_vote_song_fk",
      columns: [t.playlistId, t.songId],
      foreignColumns: [playlistSong.playlistId, playlistSong.id],
    }).onDelete("cascade"),
  ],
);

export const playlistRate = pgTable(
  "wedding_playlist_rate",
  {
    key: text().primaryKey(),
    windowStart: timestamp({ withTimezone: true }).notNull(),
    count: integer().notNull(),
  },
  (t) => [index("wedding_playlist_rate_window_idx").on(t.windowStart)],
);
