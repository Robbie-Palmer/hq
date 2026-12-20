#!/usr/bin/env bash
set -euo pipefail
umask 077

target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

# shellcheck source=vector-development-ssh.sh
source "${script_dir}/vector-development-ssh.sh"
vector_development_prepare_ssh "${target}"

ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" 'bash -se' <<'REMOTE'
set -euo pipefail

cache_name=homelab
server_name=vector
local_endpoint=http://127.0.0.1:8080
expected_public_key='homelab:3R+xNnNwYwQydO6lruvsqTcbF59LBu1pJAmiXZKuSBs='
root_config=/root/.config
temporary_config=
writer_config_tmp=
writer_token_tmp=

cleanup() {
  unset admin_token writer_token
  [[ -z ${writer_config_tmp} ]] || rm -f -- "${writer_config_tmp}"
  [[ -z ${writer_token_tmp} ]] || rm -f -- "${writer_token_tmp}"
  if [[ -n ${temporary_config} ]]; then
    rm -rf -- "${temporary_config}"
  fi
}
trap cleanup EXIT

test "$(hostname)" = vector-development
test "$(id -u)" = 0
systemctl is-active --quiet atticd.service

if ! XDG_CONFIG_HOME=${root_config} attic cache info "${server_name}:${cache_name}" >/dev/null 2>&1; then
  temporary_config=$(mktemp -d /tmp/vector-attic-bootstrap.XXXXXX)
  chmod 0700 "${temporary_config}"
  admin_token=$(
    atticd-atticadm make-token \
      --sub vector-attic-bootstrap \
      --validity 10m \
      --pull "${cache_name}" \
      --push "${cache_name}" \
      --create-cache "${cache_name}" \
      --configure-cache "${cache_name}" \
      --configure-cache-retention "${cache_name}"
  )
  install -d -m 0700 "${temporary_config}/attic"
  printf '%s\n' "${admin_token}" >"${temporary_config}/attic/bootstrap.token"
  cat >"${temporary_config}/attic/config.toml" <<EOF
[servers.${server_name}]
endpoint = "${local_endpoint}"
token-file = "${temporary_config}/attic/bootstrap.token"
EOF
  unset admin_token

  if ! XDG_CONFIG_HOME=${temporary_config} attic cache info \
    "${server_name}:${cache_name}" >/dev/null 2>&1; then
    XDG_CONFIG_HOME=${temporary_config} attic cache create \
      --public \
      --priority 41 \
      "${server_name}:${cache_name}"
  fi
  XDG_CONFIG_HOME=${temporary_config} attic cache configure \
    --public \
    --priority 41 \
    --retention-period "3 months" \
    "${server_name}:${cache_name}"

  writer_token=$(
    atticd-atticadm make-token \
      --sub vector-attic-writer \
      --validity 1y \
      --pull "${cache_name}" \
      --push "${cache_name}"
  )
  install -d -m 0700 -o root -g root "${root_config}/attic"
  writer_token_tmp=$(mktemp "${root_config}/attic/vector.token.XXXXXX")
  writer_config_tmp=$(mktemp "${root_config}/attic/config.toml.XXXXXX")
  printf '%s\n' "${writer_token}" >"${writer_token_tmp}"
  unset writer_token
  cat >"${writer_config_tmp}" <<EOF
[servers.${server_name}]
endpoint = "${local_endpoint}"
token-file = "${root_config}/attic/vector.token"
EOF
  chown root:root "${writer_token_tmp}" "${writer_config_tmp}"
  chmod 0600 "${writer_token_tmp}" "${writer_config_tmp}"
  mv -fT -- "${writer_token_tmp}" "${root_config}/attic/vector.token"
  writer_token_tmp=
  mv -fT -- "${writer_config_tmp}" "${root_config}/attic/config.toml"
  writer_config_tmp=
fi

cache_info=$(XDG_CONFIG_HOME=${root_config} attic cache info "${server_name}:${cache_name}" 2>&1)
actual_public_key=$(sed -n 's/^[[:space:]]*Public Key: //p' <<<"${cache_info}")
if [[ ${actual_public_key} != "${expected_public_key}" ]]; then
  printf 'Attic cache public key mismatch\nexpected: %s\nactual:   %s\n' \
    "${expected_public_key}" "${actual_public_key:-missing}" >&2
  echo "Update both hosts' binaryCaches key before trusting this cache" >&2
  exit 1
fi
curl --fail --silent --show-error \
  "${local_endpoint}/${cache_name}/nix-cache-info" \
  | grep -Fx 'StoreDir: /nix/store' >/dev/null
REMOTE

echo "Vector's homelab cache is initialized and its root writer credential is valid"
