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
target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-}

for command in doppler git install python3 ssh; do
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
if [[ -z ${target} ]]; then
  target=root@${lan_address}
fi
export VECTOR_DEVELOPMENT_TAILNET_TARGET=${target}

port_open() {
  local port=${1:?port is required}

  python3 - "${lan_address}" "${port}" <<'PY'
import socket
import sys

try:
    with socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=2):
        pass
except OSError:
    raise SystemExit(1)
PY
}

vector_reachable() {
  port_open 22 || port_open "${initrd_ssh_port}"
}

restore_powered_off=0
if [[ -e ${restore_powered_off_file} ]]; then
  restore_powered_off=1
else
  initially_reachable=0
  for _ in $(seq 1 30); do
    if vector_reachable; then
      initially_reachable=1
      break
    fi
    sleep 2
  done
  if [[ ${initially_reachable} == 0 ]]; then
    restore_powered_off=1
    install -m 0600 /dev/null "${restore_powered_off_file}"
  fi
fi

power_off_vector() {
  if ! VECTOR_DEVELOPMENT_SHUTDOWN=vector-development \
    "${scripts_directory}/shutdown-vector-development.sh"; then
    return 1
  fi
  for _ in $(seq 1 60); do
    if ! port_open 22; then
      rm -f "${restore_powered_off_file}"
      echo "Vector returned to its original powered-off state"
      return 0
    fi
    sleep 2
  done
  echo "Vector did not power off after the update" >&2
  return 1
}

cleanup_failed_update() {
  local status=$?

  trap - EXIT
  if [[ ${status} != 0 && ${restore_powered_off} == 1 ]]; then
    echo "Vector update failed; attempting to restore its powered-off state" >&2
    if port_open 22; then
      if ! power_off_vector; then
        echo "Vector remains marked for shutdown after a later retry" >&2
      fi
    else
      echo "Vector is not reachable over normal SSH; its shutdown marker remains" >&2
    fi
  fi
  exit "${status}"
}
trap cleanup_failed_update EXIT

VECTOR_DEVELOPMENT_SKIP_HEALTH=1 \
  "${scripts_directory}/wake-vector-development.sh"

VECTOR_DEVELOPMENT_REBUILD_ACTION=boot \
  VECTOR_DEVELOPMENT_SKIP_HEALTH=1 \
  "${scripts_directory}/rebuild-vector-development.sh"

source "${scripts_directory}/vector-development-ssh.sh"
vector_development_prepare_ssh "${target}"
ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'test "$(hostname)" = vector-development && systemd-run --quiet --unit=vector-update-reboot --on-active=2s systemctl reboot'

ssh_closed=0
for _ in $(seq 1 60); do
  if ! port_open 22; then
    ssh_closed=1
    break
  fi
  sleep 2
done
if [[ ${ssh_closed} != 1 ]]; then
  echo "Vector did not leave normal SSH after the reboot request" >&2
  exit 1
fi

"${scripts_directory}/wake-vector-development.sh"

actual_revision=$(ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'nixos-version --configuration-revision')
if [[ ${actual_revision} != "${source_revision}" ]]; then
  echo "Vector booted revision ${actual_revision}, expected ${source_revision}" >&2
  exit 1
fi

if [[ ${restore_powered_off} == 1 ]]; then
  power_off_vector
  trap - EXIT
  exit 0
fi

trap - EXIT
echo "Vector was awake before the update and remains awake"
