import { isAbsolute } from "node:path";
import { check } from "../rehearsal/stores";

// The owning mise tasks provide the pinned installation before any secret injection.
export function dopplerPath() {
  const path = process.env.INBOX_SIGNAL_DOPPLER;
  check(path && isAbsolute(path) && path.endsWith("/doppler"), "Doppler installation");
  return path;
}

export const dopplerEnv = { HOME: process.env.HOME, PATH: "/usr/bin:/bin" };
