#!/usr/bin/env bash

set -euo pipefail

umask 077

if [[ ${1:-} == --write-for-gaming ]]; then
  if [[ $(id -un) != gaming ]]; then
    echo "RPCN configuration must be written by the gaming account." >&2
    exit 1
  fi

  rpcn_directory=${HOME}/.config/rpcs3
  rpcn_file=${rpcn_directory}/rpcn.yml
  install -d -m 0700 "${rpcn_directory}"
  temporary_file=$(mktemp "${rpcn_directory}/rpcn.yml.XXXXXX")
  trap 'rm -f -- "${temporary_file}"' EXIT
  cat >"${temporary_file}"
  chmod 0600 "${temporary_file}"
  mv -f -- "${temporary_file}" "${rpcn_file}"
  trap - EXIT
  exit 0
fi

if [[ ${EUID} -ne 0 ]]; then
  echo "Run this command as root." >&2
  exit 1
fi

IFS= read -r rpcn_username
IFS= read -r rpcn_derived_password
IFS= read -r rpcn_token

if [[ ! ${rpcn_username} =~ ^[a-zA-Z0-9_-]{3,16}$ ]]; then
  echo "RPCN username must be 3-16 characters using letters, numbers, '-' or '_'." >&2
  exit 1
fi

if [[ ! ${rpcn_derived_password} =~ ^[0-9A-F]{64}$ ]]; then
  echo "Expected RPCS3's 64-character derived RPCN password." >&2
  exit 1
fi

if [[ ! ${rpcn_token} =~ ^[0-9A-Z]{16}$ ]]; then
  echo "RPCN activation token must be 16 uppercase letters or numbers." >&2
  exit 1
fi

cat <<EOF | runuser -u gaming -- env HOME=/home/gaming "${BASH_SOURCE[0]}" --write-for-gaming
Version: 2
Host: np.rpcs3.net
NPID: ${rpcn_username}
Password: ${rpcn_derived_password}
Token: ${rpcn_token}
Hosts: Official RPCN Server|np.rpcs3.net
Experimental IPv6 support: false
EOF

echo "Configured RPCN credentials for the gaming user."
