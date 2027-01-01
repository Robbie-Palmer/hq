import { z } from "zod";

// The invite token grants guest access. This anonymous identifier only lets
// the playlist recognise a vote after refresh. Names stay in the form until
// the guest submits a suggestion to PostgreSQL.
export function guestVoterId(playlistId: string) {
  const key = "wedding-voter-" + encodeURIComponent(playlistId) + "=";
  const fallback = crypto.randomUUID();
  try {
    const stored = document.cookie
      .split("; ")
      .find((part) => part.startsWith(key));
    const parsed = z.uuid().safeParse(stored?.slice(key.length));
    if (parsed.success) return parsed.data;
    document.cookie =
      key +
      fallback +
      "; Path=/wedding-planner/playlist; Secure; SameSite=Strict";
  } catch {
    // A guest who blocks cookies can still vote during this page load.
  }
  return fallback;
}
