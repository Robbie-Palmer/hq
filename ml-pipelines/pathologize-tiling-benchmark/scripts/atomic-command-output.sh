#!/usr/bin/env bash

write_command_output_atomically() (
  local output_path=$1
  local output_directory
  local temporary_path
  local status
  shift

  # shellcheck disable=SC2329  # Invoked by the signal and EXIT traps below.
  cleanup_temporary_output() {
    if [[ -n ${temporary_path} ]]; then
      rm --force -- "${temporary_path}"
    fi
  }

  output_directory=$(dirname -- "${output_path}")
  mkdir --parents "${output_directory}"
  temporary_path=$(mktemp "${output_directory}/.benchmark-output.XXXXXX")
  trap cleanup_temporary_output EXIT
  trap 'cleanup_temporary_output; trap - EXIT; exit 129' HUP
  trap 'cleanup_temporary_output; trap - EXIT; exit 130' INT
  trap 'cleanup_temporary_output; trap - EXIT; exit 143' TERM
  if "$@" >"${temporary_path}"; then
    if mv --no-target-directory -- "${temporary_path}" "${output_path}"; then
      temporary_path=
      return 0
    else
      status=$?
    fi
  else
    status=$?
  fi
  return "${status}"
)
