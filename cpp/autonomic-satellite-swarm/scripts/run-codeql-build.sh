#!/usr/bin/env bash

set -euo pipefail

firmware_targets=${CODEQL_CPP_FIRMWARE_TARGETS:-all}

case "${firmware_targets}" in
  all | uno | esp32 | none)
    ;;
  *)
    echo "CODEQL_CPP_FIRMWARE_TARGETS must be all, uno, esp32, or none" >&2
    exit 2
    ;;
esac

compile_firmware_targets() {
  local uno_pid esp32_pid status

  mise run firmware:uno &
  uno_pid=$!
  mise run firmware:esp32 &
  esp32_pid=$!

  status=0
  if ! wait "${uno_pid}"; then
    status=1
  fi
  if ! wait "${esp32_pid}"; then
    status=1
  fi
  return "${status}"
}

mise run clean
mise run build

case "${firmware_targets}" in
  all)
    compile_firmware_targets
    ;;
  uno)
    mise run firmware:uno
    ;;
  esp32)
    mise run firmware:esp32
    ;;
  none)
    ;;
  *)
    echo "Unexpected firmware target after validation: ${firmware_targets}" >&2
    exit 2
    ;;
esac
