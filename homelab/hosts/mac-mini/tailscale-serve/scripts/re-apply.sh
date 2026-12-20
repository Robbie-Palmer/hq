#!/usr/bin/env bash
set -euo pipefail

# Re-applies the stable tailnet listeners without disturbing listeners owned
# by T3 Code or observability. Other serve invocations can overwrite these,
# so launchd periodically verifies and restores them.

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

SB_PORT="${SB_PORT:-3001}"
SB_HTTPS_PORT="${SB_HTTPS_PORT:-8444}"
VIRGIN_TV_PORT="${VIRGIN_TV_PORT:-30775}"
VIRGIN_TV_HTTPS_PORT="${VIRGIN_TV_HTTPS_PORT:-8445}"

if ! command -v tailscale >/dev/null 2>&1; then
  echo "$(date '+%F %T') tailscale command not found; skipping" >&2
  exit 0
fi

if ! tailscale status >/dev/null 2>&1; then
  echo "$(date '+%F %T') tailscale not connected; skipping" >&2
  exit 0
fi

status_json="$(tailscale serve status --json 2>/dev/null || echo '{}')"

ensure_listener() {
  local name=$1
  local https_port=$2
  local backend_port=$3

  if echo "${status_json}" \
    | grep -q "\"[^\"]*:${https_port}\"" \
    && echo "${status_json}" | grep -q "127.0.0.1:${backend_port}"; then
    return
  fi

  echo "$(date '+%F %T') re-applying Tailscale Serve for ${name} on HTTPS ${https_port}"
  tailscale serve --yes --bg --https="${https_port}" "${backend_port}"
}

ensure_listener SilverBullet "${SB_HTTPS_PORT}" "${SB_PORT}"
ensure_listener virgin-tv-remote "${VIRGIN_TV_HTTPS_PORT}" "${VIRGIN_TV_PORT}"
