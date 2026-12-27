#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# The helper is linted separately and resolved from this file.
# shellcheck disable=SC1091
source "${script_directory}/resolve-repository-output.sh"

test_root=$(mktemp --directory)
trap 'rm --recursive --force "${test_root}"' EXIT

repository_root=${test_root}/repository
external_root=${test_root}/external
mkdir --parents "${repository_root}/reports" "${external_root}"

expected=${repository_root}/reports/result.json
actual=$(resolve_repository_output_path "${repository_root}" "${expected}")
[[ ${actual} == "${expected}" ]]

if resolve_repository_output_path \
  "${repository_root}" \
  "${repository_root}/../external/result.json" >/dev/null 2>&1; then
  echo "parent traversal escaped the repository" >&2
  exit 1
fi

ln --symbolic "${external_root}" "${repository_root}/linked"
if resolve_repository_output_path \
  "${repository_root}" \
  "${repository_root}/linked/result.json" >/dev/null 2>&1; then
  echo "symlink traversal escaped the repository" >&2
  exit 1
fi
