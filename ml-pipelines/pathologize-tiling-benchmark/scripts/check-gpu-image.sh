#!/usr/bin/env bash
set -euo pipefail

image=${1:-ghcr.io/robbie-palmer/pathologize-gpu-benchmark:0.2.0}
image_id=$(docker image inspect --format '{{.Id}}' "${image}")

docker run --rm \
  --entrypoint pathologize-benchmark-image-check \
  --user 1000:1000 \
  "${image_id}" \
  dependencies --profile model
docker run --rm \
  --entrypoint pathologize-benchmark-image-check \
  --user 1000:1000 \
  "${image_id}" \
  files \
  --root /opt/pathologize/fixtures/cptac-coad-dicom \
  --pattern '*.dcm' \
  --expected-count 6
docker run --rm \
  --user 1000:1000 \
  "${image_id}" \
  --help >/dev/null
