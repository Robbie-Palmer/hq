#!/usr/bin/env bash
set -euo pipefail

doppler_project=${VECTOR_DEVELOPMENT_DOPPLER_PROJECT:-homelab}
doppler_config=${VECTOR_DEVELOPMENT_DOPPLER_CONFIG:-prd_remote_development_host}
skip_health=${VECTOR_DEVELOPMENT_SKIP_HEALTH:-0}
lan_grace_seconds=${VECTOR_DEVELOPMENT_LAN_GRACE_SECONDS:-10}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
network_helper=${script_dir}/vector_network.py
known_hosts=$(mktemp "${TMPDIR:-/tmp}/vector-initrd-known-hosts.XXXXXX")
trap 'rm -f "${known_hosts}"' EXIT HUP INT TERM
chmod 600 "${known_hosts}"

for command in doppler python3 ssh; do
  if ! command -v "${command}" >/dev/null 2>&1; then
    echo "${command} is required" >&2
    exit 1
  fi
done
if [[ ! -f ${network_helper} ]]; then
  echo "the Vector network helper is missing: ${network_helper}" >&2
  exit 1
fi
if [[ ${skip_health} != 0 && ${skip_health} != 1 ]]; then
  echo "VECTOR_DEVELOPMENT_SKIP_HEALTH must be 0 or 1" >&2
  exit 2
fi
if [[ ! ${lan_grace_seconds} =~ ^[0-9]+$ ]]; then
  echo "VECTOR_DEVELOPMENT_LAN_GRACE_SECONDS must be a non-negative integer" >&2
  exit 2
fi
lan_grace_seconds=$((10#${lan_grace_seconds}))

secret() {
  local name=$1

  doppler secrets get "${name}" \
    --project "${doppler_project}" \
    --config "${doppler_config}" \
    --plain
}

address=$(secret VECTOR_DEVELOPMENT_LAN_ADDRESS)
mac=$(secret VECTOR_DEVELOPMENT_WOL_MAC)
port=$(secret VECTOR_DEVELOPMENT_INITRD_SSH_PORT)
host_public_key=$(secret VECTOR_DEVELOPMENT_INITRD_HOST_PUBLIC_KEY)
tailnet_target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
tailnet_host=${tailnet_target#*@}
lan_target=root@${address}
identity_options=()
if [[ -n ${VECTOR_DEVELOPMENT_IDENTITY_FILE:-} ]]; then
  if [[ ! -r ${VECTOR_DEVELOPMENT_IDENTITY_FILE} ]]; then
    echo "cannot read Vector SSH identity ${VECTOR_DEVELOPMENT_IDENTITY_FILE}" >&2
    exit 1
  fi
  identity_options=(
    -i "${VECTOR_DEVELOPMENT_IDENTITY_FILE}"
    -o IdentitiesOnly=yes
  )
fi

if [[ ! ${address} =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "the configured Vector LAN address is invalid" >&2
  exit 1
fi
if [[ ! ${mac} =~ ^([[:xdigit:]]{2}:){5}[[:xdigit:]]{2}$ ]]; then
  echo "the configured Vector Wake-on-LAN MAC address is invalid" >&2
  exit 1
fi
if [[ ! ${port} =~ ^[0-9]+$ ]]; then
  echo "the configured Vector initrd SSH port is invalid" >&2
  exit 1
fi
if [[ ! ${host_public_key} =~ ^ssh-ed25519[[:space:]] ]]; then
  echo "the configured Vector initrd host public key is invalid" >&2
  exit 1
fi
if [[ ${tailnet_target} != *@* || -z ${tailnet_host} ]]; then
  echo "VECTOR_DEVELOPMENT_TAILNET_TARGET must include a user and host" >&2
  exit 1
fi
printf '[%s]:%s %s\n' "${address}" "${port}" "${host_public_key}" >"${known_hosts}"

vector_network() {
  if command -v uv >/dev/null 2>&1; then
    uv run --quiet "${network_helper}" "$@"
  else
    python3 "${network_helper}" "$@"
  fi
}

port_open() {
  local host=$1
  local port=$2
  local timeout_seconds=${3:-2}

  vector_network port-open \
    --host "${host}" \
    --port "${port}" \
    --timeout-seconds "${timeout_seconds}"
}

send_magic_packet() {
  vector_network send-magic-packet --mac-address "${mac}"
}

running_target() {
  local deadline
  local probe_timeout
  local remaining

  if port_open "${address}" 22; then
    printf '%s\n' "${lan_target}"
    return
  fi
  if [[ ${tailnet_host} != "${address}" ]] && port_open "${tailnet_host}" 22; then
    deadline=$(($(date +%s) + lan_grace_seconds))
    while true; do
      remaining=$((deadline - $(date +%s)))
      if ((remaining <= 0)); then
        break
      fi
      sleep 1
      remaining=$((deadline - $(date +%s)))
      if ((remaining <= 0)); then
        break
      fi
      probe_timeout=${remaining}
      if ((probe_timeout > 2)); then
        probe_timeout=2
      fi
      if port_open "${address}" 22 "${probe_timeout}"; then
        printf '%s\n' "${lan_target}"
        return
      fi
    done
    printf '%s\n' "${tailnet_target}"
    return
  fi
  return 1
}

wait_for_health() {
  local health_attempt
  local target=$1

  for health_attempt in $(seq 1 30); do
    if VECTOR_DEVELOPMENT_TAILNET_TARGET="${target}" \
      "${script_dir}/vector-development-health.sh"; then
      return 0
    fi
    echo "Vector services are not ready yet (${health_attempt}/30)" >&2
    if ((health_attempt < 30)); then
      sleep 10
    fi
  done
  return 1
}

if target=$(running_target); then
  if [[ ${skip_health} == 1 ]]; then
    echo "Vector is already running"
    exit 0
  fi
  echo "Vector is already running; checking its services"
  if wait_for_health "${target}"; then
    exit 0
  fi
  echo "Vector is running but did not pass its service health check" >&2
  exit 1
fi

send_magic_packet
echo "sent the Vector magic packet"

for wake_attempt in $(seq 1 60); do
  if port_open "${address}" "${port}"; then
    break
  fi
  if ((wake_attempt % 5 == 0)); then
    send_magic_packet
    echo "resent the Vector magic packet (${wake_attempt}/60)"
  fi
  sleep 2
done
if ! port_open "${address}" "${port}"; then
  echo "Vector did not expose initrd SSH during the bounded wake period" >&2
  echo "check AC power, Ethernet, the DHCP reservation, and the UEFI Wake-on-LAN setting" >&2
  exit 1
fi

doppler secrets get VECTOR_DEVELOPMENT_LUKS_REMOTE_KEY \
  --project "${doppler_project}" \
  --config "${doppler_config}" \
  --plain \
  | tr -d '\r\n' \
  | ssh \
      -T \
      -p "${port}" \
      "${identity_options[@]}" \
      -o BatchMode=yes \
      -o ConnectTimeout=8 \
      -o PreferredAuthentications=publickey \
      -o StrictHostKeyChecking=yes \
      -o "UserKnownHostsFile=${known_hosts}" \
      "root@${address}"
echo "submitted the vault-backed key to the Vector initrd"

for _ in $(seq 1 90); do
  if target=$(running_target); then
    if [[ ${skip_health} == 1 ]]; then
      echo "Vector SSH is ready"
      exit 0
    fi
    if wait_for_health "${target}"; then
      exit 0
    fi
    echo "Vector booted but did not pass its service health check" >&2
    exit 1
  fi
  sleep 2
done

echo "Vector accepted the unlock request but did not finish booting within three minutes" >&2
exit 1
