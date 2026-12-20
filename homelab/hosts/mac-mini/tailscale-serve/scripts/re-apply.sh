#!/usr/bin/env bash
set -euo pipefail

# Re-applies Tailscale Serve for SilverBullet (port 3001). The serve config
# can be overwritten by other Tailscale serve/funnel invocations (e.g.
# t3-code preview agents), so this script periodically verifies and
# re-applies the desired state.

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

DESIRED_PORT="${SB_PORT:-3001}"
TAILSCALE_COMMAND="${TAILSCALE_COMMAND:-tailscale}"
DESIRED_PROXY="http://127.0.0.1:${DESIRED_PORT}"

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

if jq --exit-status --arg desired_proxy "${DESIRED_PROXY}" '
  (.TCP["443"].HTTPS == true)
    and any(
      (.Web // {}) | to_entries[]?;
      (.key | endswith(":443"))
        and (.value.Handlers["/"].Proxy == $desired_proxy)
    )
' <<<"${status_json}" >/dev/null 2>&1; then
  exit 0
fi

echo "$(date '+%F %T') re-applying Tailscale Serve for SilverBullet on port ${DESIRED_PORT}"
"${TAILSCALE_COMMAND}" serve --bg "${DESIRED_PORT}"
