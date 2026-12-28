#!/usr/bin/env bash
set -euo pipefail

repository_root=$(git rev-parse --show-toplevel)
fixture_root=${repository_root}/ml-pipelines/pathologize-tiling-benchmark/data/tiff-gpu
image=ghcr.io/robbie-palmer/pathologize-cucim-benchmark:0.2.0
staged_fixture_root=$(mktemp --directory)
trap 'rm --recursive --force "${staged_fixture_root}"' EXIT

uv run \
  --directory "${repository_root}/ml-pipelines/pathologize-tiling-benchmark" \
  --locked \
  pathologize-tiff-gpu-decode-benchmark stage-fixtures \
  --destination-root "${staged_fixture_root}" \
  --fixture-root "${fixture_root}" \
  --fixture-manifest "${repository_root}/ml-pipelines/pathologize-tiling-benchmark/fixtures/tiff-gpu-manifest.json"

docker build \
  --platform linux/amd64 \
  --file "${repository_root}/ml-pipelines/pathologize-tiling-benchmark/container/cucim.Dockerfile" \
  --build-context "tiff_fixtures=${staged_fixture_root}" \
  --pull=false \
  --provenance=false \
  --tag "${image}" \
  "${repository_root}"
