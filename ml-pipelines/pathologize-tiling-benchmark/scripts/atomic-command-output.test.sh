#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# The helper is linted separately and resolved from this file.
# shellcheck disable=SC1091
source "${script_directory}/atomic-command-output.sh"

readonly TEMPORARY_OUTPUT_PATTERN='.benchmark-output.*'

fail_after_output() {
  printf 'incomplete\n'
  return 42
}

succeed_with_output() {
  printf 'complete\n'
}

wait_for_signal() {
  while true; do
    sleep 1
  done
}

wait_for_temporary_output_cleanup() {
  local directory=$1
  local temporary_output

  for _ in {1..100}; do
    temporary_output=$(find "${directory}" -name "${TEMPORARY_OUTPUT_PATTERN}" -print -quit)
    if [[ -z ${temporary_output} ]]; then
      return 0
    fi
    sleep 0.01
  done
  return 1
}

if [[ ${1:-} == interrupt-child ]]; then
  write_command_output_atomically "$2" wait_for_signal
  exit 0
fi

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
[[ -z $(find "$(dirname -- "${result_path}")" -name "${TEMPORARY_OUTPUT_PATTERN}" -print -quit) ]]

write_command_output_atomically "${result_path}" succeed_with_output
[[ $(<"${result_path}") == complete ]]
[[ -z $(find "$(dirname -- "${result_path}")" -name "${TEMPORARY_OUTPUT_PATTERN}" -print -quit) ]]

directory_result=${test_root}/reports/directory
mkdir --parents "${directory_result}"
if write_command_output_atomically "${directory_result}" succeed_with_output; then
  echo "directory destination unexpectedly succeeded" >&2
  exit 1
else
  status=$?
fi
[[ ${status} -ne 0 ]]
[[ -d ${directory_result} ]]
[[ -z $(find "$(dirname -- "${directory_result}")" -name "${TEMPORARY_OUTPUT_PATTERN}" -print -quit) ]]

signal_result=${test_root}/reports/interrupted.json
printf 'previous\n' >"${signal_result}"
setsid bash "${BASH_SOURCE[0]}" interrupt-child "${signal_result}" &
signal_pid=$!
for _ in {1..100}; do
  if [[ -n $(find "$(dirname -- "${signal_result}")" -name "${TEMPORARY_OUTPUT_PATTERN}" -print -quit) ]]; then
    break
  fi
  sleep 0.01
done
kill -TERM -- "-${signal_pid}"
if wait "${signal_pid}"; then
  echo "interrupted command unexpectedly succeeded" >&2
  exit 1
else
  status=$?
fi
[[ ${status} -eq 143 ]]
[[ $(<"${signal_result}") == previous ]]
wait_for_temporary_output_cleanup "$(dirname -- "${signal_result}")"
[[ -z $(find "$(dirname -- "${signal_result}")" -name "${TEMPORARY_OUTPUT_PATTERN}" -print -quit) ]]
