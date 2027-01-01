#!/usr/bin/env bash
set -euo pipefail

homelab_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
installer="${homelab_root}/hosts/mac-mini/virgin-tv-remote/scripts/install-tunnel.sh"
fixture_root=$(mktemp -d)
fixture_home="${fixture_root}/home&family"
fixture_bin="${fixture_root}/bin"
trace="${fixture_root}/launchctl.trace"
trap 'rm -rf -- "${fixture_root}"' EXIT

mkdir -p "${fixture_home}" "${fixture_bin}"
cat >"${fixture_bin}/launchctl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${LAUNCHCTL_TRACE}"
EOF
chmod +x "${fixture_bin}/launchctl"

HOME="${fixture_home}" \
HOME_KUBECONFIG="${fixture_home}/.kube/config" \
HOME_KUBE_CONTEXT="colima&homelab-k3s" \
LAUNCHCTL_TRACE="${trace}" \
PATH="${fixture_bin}:/usr/bin:/bin" \
  "${installer}"

installed_plist="${fixture_home}/Library/LaunchAgents/homelab.virgin-tv-tunnel.plist"
plutil -lint "${installed_plist}" >/dev/null
if grep -q '__HOME__\|__HOMELAB_ROOT__\|__KUBECONFIG__\|__KUBE_CONTEXT__' \
  "${installed_plist}"; then
  echo "Installed plist contains an unresolved placeholder" >&2
  exit 1
fi
grep -q 'port-forward.sh' "${installed_plist}"
grep -q 'home&amp;family/.kube/config' "${installed_plist}"
grep -q 'colima&amp;homelab-k3s' "${installed_plist}"
grep -q '^bootout ' "${trace}"
grep -q '^bootstrap ' "${trace}"
grep -q '^kickstart ' "${trace}"

rendered=$(kubectl kustomize "${homelab_root}/../kubernetes/apps/k3s/overlays/home-virgin-tv-remote")
grep -q 'type: ClusterIP' <<<"${rendered}"
! grep -q 'type: NodePort\|nodePort:' <<<"${rendered}"
