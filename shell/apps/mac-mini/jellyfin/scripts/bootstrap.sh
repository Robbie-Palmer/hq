#!/usr/bin/env bash
bash "$(dirname "${BASH_SOURCE[0]}")/../../check-state.sh" jellyfin || exit 1
set -euo pipefail

# One-time bootstrap for the Jellyfin stack on the Mac mini hub.

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

MAC_MINI_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
JELLYFIN_DIR="${MAC_MINI_ROOT}/jellyfin"
ENV_FILE="${JELLYFIN_DIR}/.env"
LAUNCHD_AGENT="homelab.jellyfin"
LAUNCHD_TARGET="${HOME}/Library/LaunchAgents/${LAUNCHD_AGENT}.plist"

require_command() {
  local name="$1"
  if ! command -v "$name" >/dev/null 2>&1; then
    echo "Missing required command: $name" >&2
    exit 1
  fi
}

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "bootstrap.sh must run on the macOS hub (Mac mini)." >&2
  exit 1
fi

require_command brew

# 1. Container runtime -----------------------------------------------------
if ! command -v colima >/dev/null 2>&1; then
  echo "Installing colima via Homebrew"
  brew install colima
fi
for tool in docker docker-compose; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Installing $tool via Homebrew"
    brew install "$tool"
  fi
done
require_command colima
require_command docker
require_command docker-compose

# Remove a stale credential helper that breaks image pulls when the original
# tool is no longer installed.
if [[ -f "${HOME}/.docker/config.json" ]] && command -v jq >/dev/null 2>&1; then
  stale_store="$(jq -r '.credsStore // empty' "${HOME}/.docker/config.json" 2>/dev/null)"
  if [[ -n "$stale_store" ]] && ! command -v "docker-credential-${stale_store}" >/dev/null 2>&1; then
    echo "Removing stale credsStore \"${stale_store}\" from ~/.docker/config.json"
    tmpfile="$(mktemp "${HOME}/.docker/config.json.XXXXXX")"
    trap 'rm -f "$tmpfile"' EXIT
    jq 'del(.credsStore)' "${HOME}/.docker/config.json" > "$tmpfile" \
      && mv "$tmpfile" "${HOME}/.docker/config.json"
  fi
fi

# 2. Environment -----------------------------------------------------------
if [[ ! -f "$ENV_FILE" ]]; then
  cp "${JELLYFIN_DIR}/.env.example" "$ENV_FILE"
  echo "Created $ENV_FILE from the example template."
  echo "Set MEDIA_DIR to your media library, then re-run."
  exit 1
fi

# Generate admin credentials on first bootstrap so provision.sh can complete
# the Jellyfin setup without the interactive web wizard.
if ! grep -qE '^JELLYFIN_ADMIN_USER=' "$ENV_FILE"; then
  JELLYFIN_ADMIN_PASSWORD="$(openssl rand -base64 32)"
  printf 'JELLYFIN_ADMIN_USER=admin\nJELLYFIN_ADMIN_PASSWORD=%s\n' "$JELLYFIN_ADMIN_PASSWORD" >> "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "Generated Jellyfin admin credentials; saved to $ENV_FILE (gitignored)."
fi

env_value() {
  local key="$1"
  grep -F "${key}=" "$ENV_FILE" | tail -1 | cut -d= -f2- \
    | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

MEDIA_DIR="$(env_value MEDIA_DIR)"
JELLYFIN_PORT="$(env_value JELLYFIN_PORT)"
JELLYFIN_PORT="${JELLYFIN_PORT:-8096}"
JELLYFIN_CONFIG_DIR="$(env_value JELLYFIN_CONFIG_DIR)"
JELLYFIN_CONFIG_DIR="${JELLYFIN_CONFIG_DIR:-./data/config}"
[[ "$JELLYFIN_CONFIG_DIR" == /* ]] || JELLYFIN_CONFIG_DIR="${JELLYFIN_DIR}/${JELLYFIN_CONFIG_DIR}"

if [[ -z "$MEDIA_DIR" ]]; then
  echo "MEDIA_DIR is not set in $ENV_FILE" >&2
  exit 1
fi
if [[ ! -d "$MEDIA_DIR" ]]; then
  echo "MEDIA_DIR does not exist on this machine: $MEDIA_DIR" >&2
  echo "Is the media volume connected and mounted?" >&2
  exit 1
fi
mkdir -p "$MEDIA_DIR/TV" "$MEDIA_DIR/Movies"

# 3. Trakt plugin ------------------------------------------------------------
# Pinned release: v30 carries the fix for a MissingMethodException under
# Jellyfin 10.11 (see ADR 021). Installed manually so a fresh bootstrap gets
# the plugin without relying on the dashboard catalog.
TRAKT_PLUGIN_VERSION="30.0.0.0"
TRAKT_PLUGIN_SHA256="61e7b311de2d113d2d0656135d5656740cfc27e000e2dba5aa4e9aa150d43faa"
TRAKT_PLUGIN_DIR="${JELLYFIN_CONFIG_DIR}/plugins/Trakt/${TRAKT_PLUGIN_VERSION}"
if [[ -f "${TRAKT_PLUGIN_DIR}/Trakt.dll" ]]; then
  echo "Trakt plugin ${TRAKT_PLUGIN_VERSION} already installed."
else
  workdir="$(mktemp -d)"
  trap 'rm -rf "$workdir"' EXIT
  curl -fsSL --proto '=https' --tlsv1.2 \
    "https://github.com/jellyfin/jellyfin-plugin-trakt/releases/download/v${TRAKT_PLUGIN_VERSION%%.*}/trakt_${TRAKT_PLUGIN_VERSION}.zip" \
    -o "${workdir}/trakt.zip"
  echo "${TRAKT_PLUGIN_SHA256}  ${workdir}/trakt.zip" | shasum -a 256 -c - \
    || { echo "Trakt plugin checksum mismatch" >&2; exit 1; }
  unzip -o -q "${workdir}/trakt.zip" -d "${workdir}/plugin"
  mkdir -p "$TRAKT_PLUGIN_DIR"
  cp "${workdir}/plugin/Trakt.dll" "${workdir}/plugin/meta.json" "$TRAKT_PLUGIN_DIR/"
  echo "Installed Trakt plugin ${TRAKT_PLUGIN_VERSION} into $TRAKT_PLUGIN_DIR"
fi

# 4. VM setup --------------------------------------------------------------
if colima status >/dev/null 2>&1; then
  echo "colima is already running; keeping its current configuration."
  echo "If the media drive is not visible to containers, recreate it with:"
  echo "  colima delete && mise run //homelab:bootstrap"
else
  echo "Starting colima"
  colima start \
    --vm-type vz \
    --mount-type virtiofs \
    --cpu "${COLIMA_CPU:-4}" \
    --memory "${COLIMA_MEMORY:-4}" \
    --mount "${HOME}:w" \
    --mount /Volumes
fi

# 5. LaunchAgent -----------------------------------------------------------
# Escape sed metacharacters in replacement strings to prevent injection.
sed_escape() { printf '%s' "$1" | sed 's/[&/\]/\\&/g'; }
MAC_MINI_ROOT_ESC="$(sed_escape "$MAC_MINI_ROOT")"
HOME_ESC="$(sed_escape "$HOME")"
sed \
  -e "s|__MAC_MINI_ROOT__|${MAC_MINI_ROOT_ESC}|g" \
  -e "s|__HOME__|${HOME_ESC}|g" \
  "${JELLYFIN_DIR}/launchd/${LAUNCHD_AGENT}.plist" > "$LAUNCHD_TARGET"

launchctl bootout "gui/$(id -u)" "$LAUNCHD_TARGET" 2>/dev/null || true
if ! launchctl bootstrap "gui/$(id -u)" "$LAUNCHD_TARGET"; then
  echo "Failed to install LaunchAgent ${LAUNCHD_AGENT}" >&2
  exit 1
fi
if ! launchctl kickstart -k "gui/$(id -u)/${LAUNCHD_AGENT}"; then
  echo "Failed to start LaunchAgent ${LAUNCHD_AGENT}" >&2
  exit 1
fi
echo "Installed and started LaunchAgent ${LAUNCHD_AGENT}"

# 6. Bring up the stack ----------------------------------------------------
DOCKER_CONTEXT=colima docker compose \
  --project-directory "$JELLYFIN_DIR" \
  up -d

# 7. Configure Jellyfin ----------------------------------------------------
echo "Waiting for Jellyfin to accept connections..."
healthy=false
for _ in $(seq 1 20); do
  if curl -fsS "http://localhost:${JELLYFIN_PORT}/health" >/dev/null 2>&1; then
    healthy=true
    break
  fi
  sleep 3
done
if [[ "$healthy" != "true" ]]; then
  echo "Jellyfin did not become healthy within 60 seconds" >&2
  exit 1
fi
bash "${JELLYFIN_DIR}/scripts/provision.sh"

# 8. Report access ----------------------------------------------------------
echo ""
echo "Jellyfin is up. Access the web UI at:"
echo "  local:   http://localhost:${JELLYFIN_PORT}"
LAN_IF="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
LAN_IP="$(ipconfig getifaddr "$LAN_IF" 2>/dev/null || true)"
if [[ -n "$LAN_IP" ]]; then
  echo "  LAN:     http://${LAN_IP}:${JELLYFIN_PORT}  (Fire TV Stick)" # NOSONAR S5332: informational echo, not a network request
fi
TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
if [[ -n "$TAILSCALE_IP" ]]; then
  echo "  tailnet: http://${TAILSCALE_IP}:${JELLYFIN_PORT}  (phone / laptop)" # NOSONAR S5332: informational echo, not a network request
fi
echo ""
echo "Add your media folders in the Jellyfin web UI: TV under /media/TV,"
echo "movies under /media/Movies. The library is mounted read-only."
