#!/usr/bin/env bash

set -euo pipefail

target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
secret_provider=${VECTOR_RPCN_SECRET_PROVIDER:-doppler}
item_uri=${VECTOR_RPCN_PASS_URI:-pass://Personal/RPCN}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
remote_script=${script_dir}/../hosts/vector-development/scripts/configure-rpcn.bash

if [[ ${1:-} != --resolved ]]; then
  for command_name in python3 ssh; do
    if ! command -v "${command_name}" >/dev/null 2>&1; then
      echo "${command_name} is required to configure RPCN" >&2
      exit 1
    fi
  done

  case ${secret_provider} in
    doppler)
      command -v doppler >/dev/null 2>&1 || {
        echo "doppler is required to configure RPCN" >&2
        exit 1
      }
      doppler me --json >/dev/null
      exec doppler run \
        --project homelab \
        --config prd_tailnet_values_vector_gaming \
        --only-secrets RPCN_USERNAME \
        --only-secrets RPCN_PASSWORD \
        --only-secrets RPCN_TOKEN \
        -- bash "${BASH_SOURCE[0]}" --resolved
      ;;
    proton-pass)
      command -v pass-cli >/dev/null 2>&1 || {
        echo "pass-cli is required to configure RPCN from Proton Pass" >&2
        exit 1
      }
      pass-cli info >/dev/null
      export RPCN_USERNAME="${item_uri}/username"
      export RPCN_PASSWORD="${item_uri}/password"
      export RPCN_TOKEN="${item_uri}/token"
      exec pass-cli run -- bash "${BASH_SOURCE[0]}" --resolved
      ;;
    *)
      echo "Unsupported VECTOR_RPCN_SECRET_PROVIDER: ${secret_provider}" >&2
      exit 1
      ;;
  esac
fi

for variable_name in RPCN_USERNAME RPCN_PASSWORD RPCN_TOKEN; do
  if [[ -z ${!variable_name:-} || ${!variable_name} == pass://* ]]; then
    echo "Proton Pass did not resolve ${variable_name}." >&2
    exit 1
  fi
  if [[ ${!variable_name} == *$'\n'* || ${!variable_name} == *$'\r'* ]]; then
    echo "${variable_name} must fit on one line." >&2
    exit 1
  fi
done

if [[ ! ${RPCN_USERNAME} =~ ^[a-zA-Z0-9_-]{3,16}$ ]]; then
  echo "RPCN username must be 3-16 characters using letters, numbers, '-' or '_'." >&2
  exit 1
fi

if [[ ! ${RPCN_TOKEN} =~ ^[0-9A-Z]{16}$ ]]; then
  echo "RPCN activation token must be 16 uppercase letters or numbers." >&2
  exit 1
fi

rpcn_derived_password=$(
  RPCN_RAW_PASSWORD=${RPCN_PASSWORD} python3 - <<'PY'
import hashlib
import os

password = os.environ["RPCN_RAW_PASSWORD"].encode()
salt = b"No matter where you go, everybody's connected."
print(hashlib.pbkdf2_hmac("sha3_256", password, salt, 200_000).hex().upper())
PY
)
unset RPCN_PASSWORD

source "${script_dir}/vector-development-ssh.sh"
vector_development_prepare_ssh "${target}"

ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'test "$(hostname)" = vector-development && install -o root -g root -m 0700 /dev/stdin /tmp/vector-development-configure-rpcn' \
  <"${remote_script}"

cleanup_remote_script() {
  ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
    'rm -f -- /tmp/vector-development-configure-rpcn' >/dev/null 2>&1 || true
}
trap cleanup_remote_script EXIT

{
  printf '%s\n' "${RPCN_USERNAME}"
  printf '%s\n' "${rpcn_derived_password}"
  printf '%s\n' "${RPCN_TOKEN}"
} | ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  '/tmp/vector-development-configure-rpcn'

unset RPCN_USERNAME RPCN_TOKEN rpcn_derived_password

ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'test "$(stat -c %a /home/gaming/.config/rpcs3/rpcn.yml)" = 600 && test "$(stat -c %U:%G /home/gaming/.config/rpcs3/rpcn.yml)" = gaming:gaming'

echo "Vector's RPCN credential file is private and ready for offline reuse."
