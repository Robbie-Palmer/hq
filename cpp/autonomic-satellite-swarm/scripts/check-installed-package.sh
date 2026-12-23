#!/usr/bin/env bash

set -euo pipefail

readonly package_root="${1:?package root is required}"
readonly source_file="${2:?smoke-test source is required}"
readonly output_file="${3:?output path is required}"
readonly working_directory="$(mktemp -d)"

cleanup() {
  rm -rf -- "$working_directory"
}
trap cleanup EXIT HUP INT TERM

"${CXX:-c++}" \
  -std=c++20 \
  "$source_file" \
  -I"$package_root/include" \
  -L"$package_root/lib" \
  -lsatellite_swarm_simulation \
  -lsatellite_swarm \
  -lsgp4_reference \
  -o "$working_directory/installed-package-smoke"

"$working_directory/installed-package-smoke"
touch "$output_file"
