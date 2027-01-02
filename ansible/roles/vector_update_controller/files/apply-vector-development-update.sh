#!/usr/bin/env bash
set -euo pipefail

source_directory=
source_revision=
while (($# > 0)); do
  case $1 in
    --source-directory)
      source_directory=${2:?--source-directory requires a path}
      shift 2
      ;;
    --source-revision)
      source_revision=${2:?--source-revision requires a revision}
      shift 2
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [[ ! ${source_revision} =~ ^[0-9a-f]{40}$ ]]; then
  echo "the source revision must be a full Git commit" >&2
  exit 2
fi
if [[ ! -d ${source_directory}/homelab ]]; then
  echo "the source directory does not contain homelab" >&2
  exit 2
fi
if [[ $(git -C "${source_directory}" rev-parse --verify HEAD) != "${source_revision}" ]]; then
  echo "the source directory does not match the requested revision" >&2
  exit 2
fi

state_directory=${VECTOR_UPDATE_STATE_DIRECTORY:-/var/lib/vector-update-controller}
credential_file=${VECTOR_UPDATE_DOPPLER_TOKEN_FILE:-/etc/vector-update-controller/doppler-token}
identity_file=${VECTOR_UPDATE_IDENTITY_FILE:-${state_directory}/id_ed25519}
known_hosts_file=${VECTOR_UPDATE_KNOWN_HOSTS_FILE:-${state_directory}/known_hosts}
restore_powered_off_file=${state_directory}/restore-powered-off
tailnet_target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
tailnet_host=${tailnet_target#*@}

for command in doppler git python3 ssh; do
  if ! command -v "${command}" >/dev/null 2>&1; then
    echo "${command} is required by the Vector update apply script" >&2
    exit 1
  fi
done
if [[ ! -r ${credential_file} || ! -s ${credential_file} ]]; then
  echo "the scoped Doppler credential is missing" >&2
  exit 1
fi
if [[ ! -r ${identity_file} || ! -s ${identity_file} ]]; then
  echo "the Vector controller SSH identity is missing" >&2
  exit 1
fi

export DOPPLER_TOKEN
DOPPLER_TOKEN=$(<"${credential_file}")
export VECTOR_DEVELOPMENT_DOPPLER_PROJECT=homelab
export VECTOR_DEVELOPMENT_DOPPLER_CONFIG=prd_remote_development_host
export VECTOR_DEVELOPMENT_IDENTITY_FILE=${identity_file}
export VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE=${known_hosts_file}
export VECTOR_DEVELOPMENT_SSH_HOST_KEY_ALIAS=vector-development.tailaa0e46.ts.net

homelab_directory=${source_directory}/homelab
scripts_directory=${homelab_directory}/scripts
network_helper=${scripts_directory}/vector_network.py
game_activity_helper=${scripts_directory}/vector-development-game-active.sh

lan_address=$(doppler secrets get VECTOR_DEVELOPMENT_LAN_ADDRESS \
  --project "${VECTOR_DEVELOPMENT_DOPPLER_PROJECT}" \
  --config "${VECTOR_DEVELOPMENT_DOPPLER_CONFIG}" \
  --plain)
initrd_ssh_port=$(doppler secrets get VECTOR_DEVELOPMENT_INITRD_SSH_PORT \
  --project "${VECTOR_DEVELOPMENT_DOPPLER_PROJECT}" \
  --config "${VECTOR_DEVELOPMENT_DOPPLER_CONFIG}" \
  --plain)
if [[ ! ${lan_address} =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "the configured Vector LAN address is invalid" >&2
  exit 1
fi
if [[ ! ${initrd_ssh_port} =~ ^[1-9][0-9]{0,4}$ ]] \
  || ((initrd_ssh_port > 65535)); then
  echo "the configured Vector initrd SSH port is invalid" >&2
  exit 1
fi
if [[ ! -f ${network_helper} ]]; then
  echo "the Vector network helper is missing: ${network_helper}" >&2
  exit 1
fi
if [[ ! -f ${game_activity_helper} ]]; then
  echo "the Vector game activity helper is missing: ${game_activity_helper}" >&2
  exit 1
fi
if [[ ${tailnet_target} != *@* || -z ${tailnet_host} ]]; then
  echo "VECTOR_DEVELOPMENT_TAILNET_TARGET must include a user and host" >&2
  exit 1
fi
port_open() {
  local host=${1:?host is required}
  local port=${2:?port is required}

  python3 "${network_helper}" port-open \
    --host "${host}" \
    --port "${port}" \
    --timeout-seconds 2
}

running_target() {
  if port_open "${lan_address}" 22; then
    printf 'root@%s\n' "${lan_address}"
    return
  fi
  if [[ ${tailnet_host} != "${lan_address}" ]] && port_open "${tailnet_host}" 22; then
    printf '%s\n' "${tailnet_target}"
    return
  fi
  return 1
}

vector_reachable() {
  running_target >/dev/null || port_open "${lan_address}" "${initrd_ssh_port}"
}

initial_power_state=unknown
if [[ -e ${restore_powered_off_file} ]]; then
  rm -f "${restore_powered_off_file}"
  echo "Discarded a legacy inferred-power-state marker; Vector will remain awake"
fi
for _ in $(seq 1 30); do
  if vector_reachable; then
    initial_power_state=awake
    break
  fi
  sleep 2
done
if [[ ${initial_power_state} == unknown ]]; then
  echo "Vector's initial power state is unknown; it will remain awake after this update"
fi

trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

VECTOR_DEVELOPMENT_SKIP_HEALTH=1 \
  VECTOR_DEVELOPMENT_TAILNET_TARGET="${tailnet_target}" \
  "${scripts_directory}/wake-vector-development.sh"

if ! target=$(running_target); then
  echo "Vector woke but neither LAN nor Tailnet SSH is reachable" >&2
  exit 1
fi
export VECTOR_DEVELOPMENT_TAILNET_TARGET=${target}
source "${scripts_directory}/vector-development-ssh.sh"
vector_development_prepare_ssh "${target}"

defer_if_game_active() {
  local activity_status

  if ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
    'bash -s' <"${game_activity_helper}"; then
    echo "Vector update deferred while a game is running"
    exit 75
  else
    activity_status=$?
  fi
  if [[ ${activity_status} != 1 ]]; then
    echo "could not determine whether Vector is running a game" >&2
    return "${activity_status}"
  fi
}

defer_if_game_active

if [[ ${VECTOR_UPDATE_VERIFY_ONLY_IF_CURRENT:-0} == 1 ]]; then
  running_revision=$(ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
    'nixos-version --configuration-revision')
  if [[ ${running_revision} == "${source_revision}" ]]; then
    VECTOR_DEVELOPMENT_TAILNET_TARGET="${target}" \
      "${scripts_directory}/wake-vector-development.sh"
    echo "Vector already runs ${source_revision}; its health check now passes"
    exit 0
  fi
fi

VECTOR_DEVELOPMENT_REBUILD_ACTION=boot \
  VECTOR_DEVELOPMENT_SKIP_HEALTH=1 \
  "${scripts_directory}/rebuild-vector-development.sh"

defer_if_game_active
ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'test "$(hostname)" = vector-development && systemd-run --quiet --unit=vector-update-reboot --on-active=2s systemctl reboot'

ssh_closed=0
for _ in $(seq 1 60); do
  if ! running_target >/dev/null; then
    ssh_closed=1
    break
  fi
  sleep 2
done
if [[ ${ssh_closed} != 1 ]]; then
  echo "Vector did not leave normal SSH after the reboot request" >&2
  exit 1
fi

VECTOR_DEVELOPMENT_TAILNET_TARGET="${tailnet_target}" \
  "${scripts_directory}/wake-vector-development.sh"

if ! target=$(running_target); then
  echo "Vector rebooted but neither LAN nor Tailnet SSH is reachable" >&2
  exit 1
fi
vector_development_prepare_ssh "${target}"

actual_revision=$(ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'nixos-version --configuration-revision')
if [[ ${actual_revision} != "${source_revision}" ]]; then
  echo "Vector booted revision ${actual_revision}, expected ${source_revision}" >&2
  exit 1
fi

if [[ ${initial_power_state} == awake ]]; then
  echo "Vector was awake before the update and remains awake"
else
  echo "Vector's initial power state was unknown and it remains awake"
fi
