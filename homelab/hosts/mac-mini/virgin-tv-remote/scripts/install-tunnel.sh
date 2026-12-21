#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
component_dir=$(cd -- "${script_dir}/.." && pwd)
homelab_root=$(cd -- "${component_dir}/../../.." && pwd)
agent=homelab.virgin-tv-tunnel
source_plist="${component_dir}/launchd/${agent}.plist"
target_plist="${HOME}/Library/LaunchAgents/${agent}.plist"
kubeconfig=${HOME_KUBECONFIG:-$HOME/.kube/config}
context=${HOME_KUBE_CONTEXT:-colima-homelab-k3s}

mkdir -p "${HOME}/Library/LaunchAgents" "${HOME}/Library/Logs/homelab"
cp "${source_plist}" "${target_plist}"
plutil -remove ProgramArguments.1 "${target_plist}"
plutil -insert ProgramArguments.1 -string \
  "${homelab_root}/hosts/mac-mini/virgin-tv-remote/scripts/port-forward.sh" \
  "${target_plist}"
plutil -remove ProgramArguments.2 "${target_plist}"
plutil -insert ProgramArguments.2 -string "${kubeconfig}" "${target_plist}"
plutil -remove ProgramArguments.3 "${target_plist}"
plutil -insert ProgramArguments.3 -string "${context}" "${target_plist}"
plutil -replace StandardOutPath -string \
  "${HOME}/Library/Logs/homelab/virgin-tv-tunnel.out.log" \
  "${target_plist}"
plutil -replace StandardErrorPath -string \
  "${HOME}/Library/Logs/homelab/virgin-tv-tunnel.err.log" \
  "${target_plist}"
plutil -lint "${target_plist}" >/dev/null

launchctl bootout "gui/$(id -u)" "${target_plist}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "${target_plist}"
launchctl kickstart "gui/$(id -u)/${agent}"
