#!/usr/bin/env bash
set -euo pipefail

if [[ $(id -un) != gaming ]]; then
  echo "Xenia Canary must run as the gaming account" >&2
  exit 1
fi

if (( $# == 0 )); then
  echo "usage: xenia-canary-proton ROM [XENIA_ARGUMENT ...]" >&2
  exit 64
fi

rom_path=$1
shift

if [[ ${rom_path} != /* || ! -f ${rom_path} ]]; then
  echo "Xbox 360 ROM must be an existing absolute path: ${rom_path}" >&2
  exit 66
fi

profile_account=/home/gaming/.local/share/xenia-canary/content/${XENIA_PROFILE_XUID}/FFFE07D1/00010000/${XENIA_PROFILE_XUID}/Account
if [[ ! -f ${profile_account} ]]; then
  echo "Xenia profile ${XENIA_PROFILE_XUID} is missing; restore the emulator save backup" >&2
  exit 78
fi

windows_rom_path=Z:${rom_path}
exec umu-run "$(command -v xenia_canary.exe)" "${windows_rom_path}" "$@"
