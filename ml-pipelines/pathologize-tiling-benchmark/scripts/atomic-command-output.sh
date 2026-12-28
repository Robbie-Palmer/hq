#!/usr/bin/env bash

write_command_output_atomically() {
  local output_path=$1
  local output_directory
  local temporary_path
  local status
  shift

  output_directory=$(dirname -- "${output_path}")
  mkdir --parents "${output_directory}"
  temporary_path=$(mktemp "${output_directory}/.benchmark-output.XXXXXX")
  if "$@" >"${temporary_path}"; then
    mv -- "${temporary_path}" "${output_path}"
    return 0
  else
    status=$?
  fi
  rm --force -- "${temporary_path}"
  return "${status}"
}
