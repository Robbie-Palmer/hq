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
home_escaped=${HOME//&/\\&}
home_escaped=${home_escaped//|/\\|}
homelab_root_escaped=${homelab_root//&/\\&}
homelab_root_escaped=${homelab_root_escaped//|/\\|}
kubeconfig_escaped=${kubeconfig//&/\\&}
kubeconfig_escaped=${kubeconfig_escaped//|/\\|}
context_escaped=${context//&/\\&}
context_escaped=${context_escaped//|/\\|}

mkdir -p "${HOME}/Library/LaunchAgents" "${HOME}/Library/Logs/homelab"
sed \
  -e "s|__HOMELAB_ROOT__|${homelab_root_escaped}|g" \
  -e "s|__HOME__|${home_escaped}|g" \
  -e "s|__KUBECONFIG__|${kubeconfig_escaped}|g" \
  -e "s|__KUBE_CONTEXT__|${context_escaped}|g" \
  "${source_plist}" >"${target_plist}"
plutil -lint "${target_plist}" >/dev/null

launchctl bootout "gui/$(id -u)" "${target_plist}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "${target_plist}"
launchctl kickstart "gui/$(id -u)/${agent}"
