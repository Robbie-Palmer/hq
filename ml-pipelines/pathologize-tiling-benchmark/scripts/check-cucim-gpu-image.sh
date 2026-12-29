#!/usr/bin/env bash
set -euo pipefail

image=${1:-ghcr.io/robbie-palmer/pathologize-cucim-benchmark:0.2.0}
image_id=$(docker image inspect --format '{{.Id}}' "${image}")

docker run --rm \
  --entrypoint pathologize-benchmark-image-check \
  --user 1000:1000 \
  "${image_id}" \
  dependencies --profile cucim
docker run --rm \
  --entrypoint pathologize-tiff-gpu-decode-benchmark \
  --user 1000:1000 \
  "${image_id}" \
  verify-fixtures \
  --fixture-root /opt/pathologize/fixtures/tiff-gpu \
  --fixture-manifest /opt/pathologize/fixtures/tiff-gpu-manifest.json
docker run --rm \
  --user 1000:1000 \
  "${image_id}" \
  --help >/dev/null
