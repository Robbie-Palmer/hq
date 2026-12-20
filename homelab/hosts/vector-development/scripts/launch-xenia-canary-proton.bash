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

profile_root=${XENIA_PROFILE_ROOT:-/home/gaming/.local/share/xenia-canary/content}
profile_xuid=
preferred_account=${profile_root}/${XENIA_PROFILE_XUID}/FFFE07D1/00010000/${XENIA_PROFILE_XUID}/Account

if [[ -f ${preferred_account} ]]; then
  profile_xuid=${XENIA_PROFILE_XUID}
else
  shopt -s nullglob
  for profile_directory in "${profile_root}"/*; do
    candidate_xuid=$(basename -- "${profile_directory}")
    if [[ ${candidate_xuid} =~ ^[0-9A-F]{16}$ ]] &&
      [[ -f ${profile_directory}/FFFE07D1/00010000/${candidate_xuid}/Account ]]; then
      profile_xuid=${candidate_xuid}
      break
    fi
  done
  shopt -u nullglob
fi

profile_arguments=()
if [[ -n ${profile_xuid} ]]; then
  profile_arguments+=("--logged_profile_slot_0_xuid=${profile_xuid}")
else
  echo "No Xenia profile exists yet; Xenia will create its default profile on first launch."
fi

windows_rom_path=Z:${rom_path}
exec umu-run "$(command -v xenia_canary.exe)" "${windows_rom_path}" "$@" "${profile_arguments[@]}"
