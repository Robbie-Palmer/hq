import { createRoute, z } from "@hono/zod-openapi";
import {
  guestPlaylistsPath,
  playlistsPath,
  playlistIdSchema,
  publicationSchema,
  publishChangesSchema,
  publishedPlaylistSchema,
  suggestionSchema,
  voteSchema,
} from "wedding-planner-contracts";
import { PlaylistError, type PlaylistRepository } from "wedding-planner-data";
import {
  guestPlaylistSchema,
  playlistSharingSchema,
} from "wedding-planner-domain";
import type { RuntimeApp } from "./runtime";
import { content, failures } from "./plan-routes";

const tags = ["playlists"];
const params = z.strictObject({ id: playlistIdSchema });
const playlistErrors = {
  ...failures,
  429: {
    description: "Request limit reached.",
    content: failures[403].content,
  },
};
const guestView = {
  description: "Public songs and the current guest's votes.",
  content: content(guestPlaylistSchema.clone().openapi("GuestPlaylist")),
};
const ownerView = {
  description: "Published songs and moderation revision.",
  content: content(publicationSchema.clone().openapi("Publication")),
};
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: content(schema),
});

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
async function hash(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
function token(request: Request) {
  const value = request.headers
    .get("authorization")
    ?.match(/^Bearer ([a-zA-Z0-9_-]{16,128})$/i)?.[1];
  if (!value) throw new PlaylistError(403, "Invalid playlist link.");
  return hash(value);
}
async function guest(request: Request, id: string, guestId: string) {
  return { id, guestId, guestTokenHash: await token(request) };
}
async function owner(request: Request, id: string, ownerId: string) {
  return { id, ownerId, adminTokenHash: await token(request) };
}
async function limit(
  store: PlaylistRepository,
  request: Request,
  scope: string,
  maximum: number,
) {
  const source =
    request.headers.get("x-wedding-source") ??
    request.headers.get("cf-connecting-ip") ??
    "unknown";
  if (!(await store.allow(await hash(`${scope}:${source}`), maximum)))
    throw new PlaylistError(429, "Please try again later.");
}

export function registerGuestPlaylists(app: RuntimeApp) {
  const path = `${guestPlaylistsPath}/{id}` as const;
  const headers = z.object({ "x-wedding-guest-id": z.uuid() });
  const common = { tags, security: [{ playlistToken: [] }] };
  app.openapi(
    createRoute({
      ...common,
      method: "get",
      path,
      operationId: "getGuestPlaylist",
      description: "Read the guest projection for an invite.",
      request: { params, headers },
      responses: { 200: guestView, ...playlistErrors },
    }),
    async (c) => {
      const access = await guest(
        c.req.raw,
        c.req.valid("param").id,
        c.req.valid("header")["x-wedding-guest-id"],
      );
      return c.json(await c.var.playlists.guest(access), 200);
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "post",
      path: `${path}/suggestions`,
      operationId: "suggestSong",
      description: "Suggest a song for a public moment.",
      request: { params, headers, body: body(suggestionSchema) },
      responses: { 201: guestView, ...playlistErrors },
    }),
    async (c) => {
      const access = await guest(
        c.req.raw,
        c.req.valid("param").id,
        c.req.valid("header")["x-wedding-guest-id"],
      );
      await limit(c.var.playlists, c.req.raw, `suggest:${access.id}`, 30);
      const input = c.req.valid("json");
      const song = {
        ...input,
        id: crypto.randomUUID(),
        contributor: { name: input.contributor.name, id: access.guestId },
      };
      return c.json(
        await c.var.playlists.guest(access, { kind: "suggest", song }),
        201,
      );
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "post",
      path: `${path}/votes`,
      operationId: "setGuestVote",
      description: "Set or clear one guest vote on a public song.",
      request: { params, headers, body: body(voteSchema) },
      responses: { 200: guestView, ...playlistErrors },
    }),
    async (c) => {
      const access = await guest(
        c.req.raw,
        c.req.valid("param").id,
        c.req.valid("header")["x-wedding-guest-id"],
      );
      await limit(c.var.playlists, c.req.raw, `vote:${access.id}`, 120);
      const { song_id, selected } = c.req.valid("json");
      return c.json(
        await c.var.playlists.guest(access, {
          kind: "vote",
          songId: song_id,
          selected,
        }),
        200,
      );
    },
  );
}

export function registerOwnerPlaylists(app: RuntimeApp) {
  const path = `${playlistsPath}/{id}` as const;
  const common = { tags, security: [{ sessionCookie: [], playlistToken: [] }] };
  app.openapi(
    createRoute({
      tags,
      security: [{ sessionCookie: [] }],
      method: "post",
      path: playlistsPath,
      operationId: "createPlaylist",
      description:
        "Publish a playlist and issue independent guest and moderation tokens.",
      request: {
        body: body(
          publishedPlaylistSchema.clone().openapi("PublishedPlaylist"),
        ),
      },
      responses: {
        201: {
          description: "Keep the moderation token private.",
          content: content(
            playlistSharingSchema.clone().openapi("PlaylistSharing"),
          ),
        },
        ...playlistErrors,
      },
    }),
    async (c) => {
      await limit(c.var.playlists, c.req.raw, "create", 5);
      const id = crypto.randomUUID();
      const guestToken = randomToken();
      const adminToken = randomToken();
      const playlist = c.req.valid("json");
      await c.var.playlists.create({
        id,
        ownerId: c.var.ownerId,
        guestTokenHash: await hash(guestToken),
        adminTokenHash: await hash(adminToken),
        playlist,
      });
      return c.json(
        {
          id,
          guest_token: guestToken,
          admin_token: adminToken,
          revision: 1,
          synced_song_ids: playlist.songs.map((song) => song.id),
        },
        201,
      );
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "get",
      path,
      operationId: "readPublication",
      description: "Review guest activity and private moderation data.",
      request: { params },
      responses: { 200: ownerView, ...playlistErrors },
    }),
    async (c) => {
      const access = await owner(
        c.req.raw,
        c.req.valid("param").id,
        c.var.ownerId,
      );
      return c.json(
        publicationSchema.parse(await c.var.playlists.owner(access)),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "put",
      path,
      operationId: "publishPlaylist",
      description:
        "Publish moderation edits while preserving concurrent guest activity.",
      request: { params, body: body(publishChangesSchema) },
      responses: { 200: ownerView, ...playlistErrors },
    }),
    async (c) => {
      const access = await owner(
        c.req.raw,
        c.req.valid("param").id,
        c.var.ownerId,
      );
      return c.json(
        publicationSchema.parse(
          await c.var.playlists.owner(access, c.req.valid("json")),
        ),
        200,
      );
    },
  );
}
