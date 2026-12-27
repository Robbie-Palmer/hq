#!/usr/bin/env bash
set -euo pipefail

repository_root=$(git rev-parse --show-toplevel)
fixture_root=${repository_root}/ml-pipelines/pathologize-tiling-benchmark/data/tiff-gpu
image=ghcr.io/robbie-palmer/pathologize-cucim-benchmark:0.2.0

uv run \
  --directory "${repository_root}/ml-pipelines/pathologize-tiling-benchmark" \
  --locked \
  pathologize-tiff-gpu-decode-benchmark verify-fixtures \
  --fixture-root "${fixture_root}" \
  --fixture-manifest "${repository_root}/ml-pipelines/pathologize-tiling-benchmark/fixtures/tiff-gpu-manifest.json"

docker build \
  --platform linux/amd64 \
  --file "${repository_root}/ml-pipelines/pathologize-tiling-benchmark/container/cucim.Dockerfile" \
  --pull=false \
  --provenance=false \
  --tag "${image}" \
  "${repository_root}"
