#!/usr/bin/env bash
set -euo pipefail

# Re-applies the stable tailnet listeners without disturbing listeners owned
# by T3 Code or observability. Other serve invocations can overwrite these,
# so launchd periodically verifies and restores them.

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

SB_PORT="${SB_PORT:-3001}"
SB_HTTPS_PORT="${SB_HTTPS_PORT:-443}"
VIRGIN_TV_PORT="${VIRGIN_TV_PORT:-30775}"
VIRGIN_TV_HTTPS_PORT="${VIRGIN_TV_HTTPS_PORT:-8445}"
TAILSCALE_COMMAND="${TAILSCALE_COMMAND:-tailscale}"

if ! command -v "${TAILSCALE_COMMAND}" >/dev/null 2>&1; then
  echo "$(date '+%F %T') tailscale command not found; skipping" >&2
  exit 0
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "$(date '+%F %T') jq command not found; skipping" >&2
  exit 0
fi

if ! "${TAILSCALE_COMMAND}" status >/dev/null 2>&1; then
  echo "$(date '+%F %T') tailscale not connected; skipping" >&2
  exit 0
fi

status_json="$("${TAILSCALE_COMMAND}" serve status --json 2>/dev/null || echo '{}')"

ensure_listener() {
  local name=$1
  local https_port=$2
  local backend_port=$3
  local desired_proxy="http://127.0.0.1:${backend_port}"

  if jq --exit-status \
    --arg https_port "${https_port}" \
    --arg desired_proxy "${desired_proxy}" '
      (.TCP[$https_port].HTTPS == true)
        and any(
          (.Web // {}) | to_entries[]?;
          (.key | endswith(":" + $https_port))
            and (.value.Handlers["/"].Proxy == $desired_proxy)
        )
    ' <<<"${status_json}" >/dev/null 2>&1; then
    return
  fi

  echo "$(date '+%F %T') re-applying Tailscale Serve for ${name} on HTTPS ${https_port}"
  "${TAILSCALE_COMMAND}" serve --yes --bg --https="${https_port}" "${backend_port}"
}

result=0
if ! ensure_listener SilverBullet "${SB_HTTPS_PORT}" "${SB_PORT}"; then
  result=1
fi
if ! ensure_listener virgin-tv-remote "${VIRGIN_TV_HTTPS_PORT}" "${VIRGIN_TV_PORT}"; then
  result=1
fi
exit "${result}"
