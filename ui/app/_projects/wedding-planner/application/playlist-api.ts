import {
  playlistIdSchema,
  playlistsPath,
  publicationSchema,
} from "wedding-planner-contracts";
import {
  applyPlaylistChanges,
  type CollaborativePlaylist,
  type PlaylistSharing,
  playlistSharingSchema,
} from "wedding-planner-domain";

async function ownerRequest(
  method: "GET" | "POST" | "PUT",
  sharing?: PlaylistSharing,
  body?: object,
) {
  const path = sharing
    ? `${playlistsPath}/${playlistIdSchema.parse(sharing.id)}`
    : playlistsPath;
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      ...(sharing ? { Authorization: `Bearer ${sharing.admin_token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401)
    throw new Error(
      "Open Exports and sign in before sharing or moderating music.",
    );
  if (response.status === 403)
    throw new Error("Use the account and backup that created this link.");
  if (response.status === 409)
    throw new Error(
      "Another editor published changes. Export your draft before getting guest changes.",
    );
  if (response.status === 429)
    throw new Error("Too many requests. Try again later.");
  if (!response.ok)
    throw new Error(
      method === "POST"
        ? "Could not create the guest link"
        : "Could not sync the playlist. Your edits are still here.",
    );
  return response.json();
}

export async function publishPlaylist(playlist: CollaborativePlaylist) {
  const { sharing } = playlist;
  const content = { ...playlist, sharing: null };
  if (!sharing) {
    const created = playlistSharingSchema.parse(
      await ownerRequest("POST", undefined, content),
    );
    return { ...playlist, sharing: created };
  }
  const remote = publicationSchema.parse(
    await ownerRequest("PUT", sharing, {
      playlist: content,
      expectedRevision: sharing.revision,
      merges: sharing.merges ?? [],
    }),
  );
  return {
    ...remote.playlist,
    sharing: {
      ...sharing,
      merges: [],
      revision: remote.revision,
      synced_song_ids: remote.playlist.songs.map((song) => song.id),
    },
  };
}

export async function fetchPublication(sharing: PlaylistSharing) {
  return publicationSchema.parse(await ownerRequest("GET", sharing));
}
export function refreshPlaylist(
  playlist: CollaborativePlaylist,
  remote: Awaited<ReturnType<typeof fetchPublication>>,
) {
  const { sharing } = playlist;
  if (!sharing) throw new Error("Create a guest link first.");
  const stale = sharing.revision !== remote.revision;
  const merges = stale ? [] : (sharing.merges ?? []);
  const refreshed = stale
    ? remote.playlist
    : applyPlaylistChanges(remote.playlist, playlist, merges);
  return {
    ...refreshed,
    sharing: {
      ...sharing,
      revision: remote.revision,
      merges,
      synced_song_ids: remote.playlist.songs.map((song) => song.id),
    },
  };
}
