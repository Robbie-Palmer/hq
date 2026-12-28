#!/usr/bin/env bash
set -euo pipefail

image=${1:-ghcr.io/robbie-palmer/pathologize-cucim-benchmark:0.2.0}

docker image inspect "${image}" >/dev/null
docker run --rm \
  --entrypoint pathologize-benchmark-image-check \
  --user 1000:1000 \
  "${image}" \
  dependencies --profile cucim
docker run --rm \
  --entrypoint pathologize-tiff-gpu-decode-benchmark \
  --user 1000:1000 \
  "${image}" \
  verify-fixtures \
  --fixture-root /opt/pathologize/fixtures/tiff-gpu \
  --fixture-manifest /opt/pathologize/fixtures/tiff-gpu-manifest.json
docker run --rm \
  --user 1000:1000 \
  "${image}" \
  --help >/dev/null
