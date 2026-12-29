#!/usr/bin/env bash

resolve_repository_output_path() {
  local repository_root=$1
  local requested_path=$2
  local resolved_repository_root
  local resolved_result_path

  resolved_repository_root=$(realpath --canonicalize-existing -- "${repository_root}")
  resolved_result_path=$(realpath --canonicalize-missing -- "${requested_path}")
  case ${resolved_result_path} in
    "${resolved_repository_root}"/*)
      printf '%s\n' "${resolved_result_path}"
      ;;
    *) return 1 ;;
  esac
}
