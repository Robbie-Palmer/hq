#!/usr/bin/env bash
set -euo pipefail

target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

# shellcheck source=vector-development-ssh.sh
source "${script_dir}/vector-development-ssh.sh"
vector_development_prepare_ssh "${target}"

for command_name in base64 openssl ssh tr; do
  if ! command -v "${command_name}" >/dev/null 2>&1; then
    echo "${command_name} is required to install the Attic server secret" >&2
    exit 1
  fi
done

if ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" "bash -c '
  set -euo pipefail
  test \"\$(hostname)\" = vector-development
  test \"\$(id -u)\" = 0
  test -f /etc/secrets/atticd.env
  test ! -L /etc/secrets/atticd.env
  test \"\$(stat -c %U:%G /etc/secrets/atticd.env)\" = root:root
  test \"\$(stat -c %a /etc/secrets/atticd.env)\" = 600
  test \"\$(wc -l </etc/secrets/atticd.env)\" = 1
  grep -Eq '\''^ATTIC_SERVER_TOKEN_RS256_SECRET_BASE64=\"[A-Za-z0-9+/=]+\"$'\'' /etc/secrets/atticd.env
'"; then
  echo "Vector's existing Attic server secret is intact"
  exit 0
fi

if ! ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" \
  'test "$(hostname)" = vector-development &&
    test "$(id -u)" = 0 &&
    test ! -e /etc/secrets/atticd.env &&
    test ! -L /etc/secrets/atticd.env'; then
  echo "Refusing to replace an existing invalid Attic secret; inspect it on Vector" >&2
  exit 1
fi

{
  printf 'ATTIC_SERVER_TOKEN_RS256_SECRET_BASE64="'
  openssl genrsa -traditional 4096 2>/dev/null | base64 | tr -d '\n'
  printf '"\n'
} | ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" "bash -c '
  set -euo pipefail
  umask 077
  test \"\$(hostname)\" = vector-development
  test \"\$(id -u)\" = 0
  install -d -m 0700 -o root -g root /etc/secrets
  secret_tmp=\$(mktemp /etc/secrets/atticd.env.XXXXXX)
  trap \"rm -f -- \\\"\${secret_tmp}\\\"\" EXIT
  cat >\"\${secret_tmp}\"
  test \"\$(wc -l <\"\${secret_tmp}\")\" = 1
  grep -Eq '\''^ATTIC_SERVER_TOKEN_RS256_SECRET_BASE64=\"[A-Za-z0-9+/=]+\"$'\'' \"\${secret_tmp}\"
  chown root:root \"\${secret_tmp}\"
  chmod 0600 \"\${secret_tmp}\"
  if ln -- \"\${secret_tmp}\" /etc/secrets/atticd.env; then
    rm -f -- \"\${secret_tmp}\"
    trap - EXIT
  else
    test -f /etc/secrets/atticd.env
    test ! -L /etc/secrets/atticd.env
    test \"\$(stat -c %U:%G /etc/secrets/atticd.env)\" = root:root
    test \"\$(stat -c %a /etc/secrets/atticd.env)\" = 600
    test \"\$(wc -l </etc/secrets/atticd.env)\" = 1
    grep -Eq '\''^ATTIC_SERVER_TOKEN_RS256_SECRET_BASE64=\"[A-Za-z0-9+/=]+\"$'\'' /etc/secrets/atticd.env
  fi
'"

echo "Installed Vector's Attic token-signing secret without writing it to the repository"
