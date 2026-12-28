#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
image=ghcr.io/robbie-palmer/pathologize-gpu-benchmark:0.2.0
image_id=$(docker image inspect --format '{{.Id}}' "${image}")

"${script_directory}/check-gpu-image.sh" "${image_id}"
docker image tag "${image_id}" "${image}"
resolved_id=$(docker image inspect --format '{{.Id}}' "${image}")
if [[ ${resolved_id} != "${image_id}" ]]; then
  echo "GPU benchmark tag moved after verification" >&2
  exit 1
fi
docker push "${image}"
