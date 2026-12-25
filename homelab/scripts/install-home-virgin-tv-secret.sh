#!/usr/bin/env bash
set -euo pipefail

export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
context=${HOME_KUBE_CONTEXT:-colima-homelab-k3s}
location=home
namespace=virgin-tv-remote
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

"${script_dir}/require-kube-context.sh" "${context}" "${location}"

if [[ -t 0 ]]; then
  read -r -s -p "Virgin TV refresh token: " refresh_token
  printf '\n'
else
  IFS= read -r refresh_token || true
fi

if [[ -z "${refresh_token:-}" ]]; then
  echo "A non-empty refresh token is required" >&2
  exit 1
fi

kubectl --context "${context}" create namespace "${namespace}" \
  --dry-run=client \
  --output=yaml \
  | kubectl --context "${context}" apply --filename - >/dev/null

printf '%s' "${refresh_token}" \
  | kubectl --context "${context}" --namespace "${namespace}" \
      create secret generic virgin-tv-remote-runtime \
      --from-file=VIRGIN_TV_REFRESH_TOKEN=/dev/stdin \
      --dry-run=client \
      --output=yaml \
  | kubectl --context "${context}" apply --filename - >/dev/null

unset refresh_token
echo "Virgin TV runtime secret is ready"
