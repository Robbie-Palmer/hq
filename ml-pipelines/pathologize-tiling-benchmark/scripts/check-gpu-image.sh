#!/usr/bin/env bash
set -euo pipefail

image=ghcr.io/robbie-palmer/pathologize-gpu-benchmark:0.2.0

docker image inspect "${image}" >/dev/null
docker run --rm \
  --entrypoint pathologize-benchmark-image-check \
  --user 1000:1000 \
  "${image}" \
  dependencies --profile model
docker run --rm \
  --entrypoint pathologize-benchmark-image-check \
  --user 1000:1000 \
  "${image}" \
  files \
  --root /opt/pathologize/fixtures/cptac-coad-dicom \
  --pattern '*.dcm' \
  --expected-count 6
docker run --rm \
  --user 1000:1000 \
  "${image}" \
  --help >/dev/null
