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

# Xenia needs alternating double/reset keys instead of the shared F10 toggle.
# The runtime marker selects that route only for the lifetime of this launch.
systemctl_path=$(command -v systemctl)
sudo_command=${VECTOR_SUDO_COMMAND:-/run/wrappers/bin/sudo}
controller_link=${VECTOR_COUCH_CONTROLLER_LINK:-/dev/input/vector-8bitdo-couch-controller}
controller_mode_marker=${VECTOR_XENIA_CONTROLLER_MODE_MARKER:-${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/vector-xenia-fast-forward}
controller_mode_fd=
game_pid=

# shellcheck disable=SC2329 # Invoked indirectly by the EXIT trap below.
restore_shared_controller_mode() {
  rm -f -- "${controller_mode_marker}"
  "${sudo_command}" -n "${systemctl_path}" restart gaming-controller-remap.service || true
}

# shellcheck disable=SC2329 # Invoked indirectly by the signal traps below.
forward_signal() {
  local signal=$1
  local status=$2

  if [[ -n ${game_pid} ]] && kill -0 "${game_pid}" 2>/dev/null; then
    kill -s "${signal}" "${game_pid}" 2>/dev/null || true
    wait "${game_pid}" 2>/dev/null || true
  fi
  exit "${status}"
}

exec {controller_mode_fd}>"${controller_mode_marker}"
if ! flock -n "${controller_mode_fd}"; then
  echo "Another Xenia launch already owns the controller fast-forward mode." >&2
  exit 1
fi
printf '%s\n' "$$" >"${controller_mode_marker}"

trap restore_shared_controller_mode EXIT
trap 'forward_signal INT 130' INT
trap 'forward_signal HUP 129' HUP
trap 'forward_signal TERM 143' TERM

"${sudo_command}" -n "${systemctl_path}" restart gaming-controller-remap.service
for ((attempt = 0; attempt < 100; attempt += 1)); do
  if [[ -e ${controller_link} ]]; then
    break
  fi
  sleep 0.05
done

windows_rom_path=Z:${rom_path}
umu-run "$(command -v xenia_canary.exe)" "${windows_rom_path}" "$@" "${profile_arguments[@]}" &
game_pid=$!
set +e
wait "${game_pid}"
game_status=$?
set -e
exit "${game_status}"
