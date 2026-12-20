#!/usr/bin/env bash
set -euo pipefail

image=localhost/virgin-tv-remote:0.1.0
profile=${HOME_COLIMA_PROFILE:-homelab-k3s}
docker_context=${HOME_DOCKER_CONTEXT:-colima-homelab-k3s}

for command in colima docker; do
  if ! command -v "${command}" >/dev/null 2>&1; then
    echo "${command} is required" >&2
    exit 1
  fi
done

docker --context "${docker_context}" image inspect "${image}" >/dev/null
runtime=$(colima ssh --profile "${profile}" -- \
  sudo k3s kubectl get node homelab-k3s \
    --output=jsonpath='{.status.nodeInfo.containerRuntimeVersion}')

if [[ ${runtime} != docker://* ]]; then
  echo "Expected the home K3s Docker runtime, found ${runtime}" >&2
  exit 1
fi

echo "${image} is available to home K3s through its Docker runtime"
