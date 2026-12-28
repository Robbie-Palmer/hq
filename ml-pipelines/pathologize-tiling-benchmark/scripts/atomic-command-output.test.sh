#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# The helper is linted separately and resolved from this file.
# shellcheck disable=SC1091
source "${script_directory}/atomic-command-output.sh"

fail_after_output() {
  printf 'incomplete\n'
  return 42
}

succeed_with_output() {
  printf 'complete\n'
}

test_root=$(mktemp --directory)
trap 'rm --recursive --force "${test_root}"' EXIT
result_path=${test_root}/reports/result.json
mkdir --parents "$(dirname -- "${result_path}")"
printf 'previous\n' >"${result_path}"

if write_command_output_atomically "${result_path}" fail_after_output; then
  echo "failing command unexpectedly succeeded" >&2
  exit 1
else
  status=$?
fi
[[ ${status} -eq 42 ]]
[[ $(<"${result_path}") == previous ]]
[[ -z $(find "$(dirname -- "${result_path}")" -name '.benchmark-output.*' -print -quit) ]]

write_command_output_atomically "${result_path}" succeed_with_output
[[ $(<"${result_path}") == complete ]]
[[ -z $(find "$(dirname -- "${result_path}")" -name '.benchmark-output.*' -print -quit) ]]
