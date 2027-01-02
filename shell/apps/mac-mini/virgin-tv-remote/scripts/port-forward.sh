#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export KUBECONFIG="${1:-${HOME_KUBECONFIG:-$HOME/.kube/config}}"
context=${2:-${HOME_KUBE_CONTEXT:-colima-homelab-k3s}}

exec kubectl \
  --context "${context}" \
  --namespace virgin-tv-remote \
  port-forward \
  --address=127.0.0.1 \
  service/virgin-tv-remote \
  30775:8080
