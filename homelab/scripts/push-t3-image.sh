#!/usr/bin/env bash
set -euo pipefail

image=${1:?t3-code image reference is required}
if [[ ! ${image} =~ ^ghcr\.io/robbie-palmer/t3-code:[0-9A-Za-z][0-9A-Za-z._-]*$ ]]; then
  echo "The t3-code image must use an explicit GHCR tag" >&2
  exit 2
fi

for command_name in docker grep mktemp rm; do
  command -v "${command_name}" >/dev/null
done

inspect_error=$(mktemp)
cleanup() {
  rm -f -- "${inspect_error}"
}
trap cleanup EXIT

if docker manifest inspect "${image}" >/dev/null 2>"${inspect_error}"; then
  echo "Refusing to overwrite published image ${image}" >&2
  exit 1
fi

if ! grep -Eiq 'manifest unknown|no such manifest|not found' "${inspect_error}"; then
  echo "Unable to prove that ${image} is unpublished" >&2
  exit 1
fi

docker push "${image}"
