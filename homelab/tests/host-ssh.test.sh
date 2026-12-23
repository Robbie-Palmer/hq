#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "${script_dir}/../scripts/host-ssh.sh"

test_dir=$(mktemp -d)
trap 'rm -rf "${test_dir}"' EXIT

trusted_key="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKxWk5kYSL6V6jYwB6XRmOLb3NmDdxwjcA6B3QyVAQ6M"
other_key="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM10tppAS+3nlXzecNqk+YUuzwN2KtT5//gwoUqhDt36"
trusted_fingerprint=$(printf '%s lifecycle-test\n' "${trusted_key}" | ssh-keygen -lf - -E sha256 | awk '{ print $2 }')

mkdir -p "${test_dir}/bin"
cat >"${test_dir}/bin/ssh-keyscan" <<EOF
#!/usr/bin/env bash
host=\${!#}
printf '%s %s\n' "\${host}" '${trusted_key}'
EOF
chmod +x "${test_dir}/bin/ssh-keyscan"
export PATH="${test_dir}/bin:${PATH}"

known_hosts=${test_dir}/known_hosts
if host_lifecycle_prepare_ssh root@first.example "${known_hosts}"; then
  echo "an unverified first host key was accepted" >&2
  exit 1
fi

host_lifecycle_prepare_ssh root@first.example "${known_hosts}" "${trusted_fingerprint}"
grep -Fq "first.example ${trusted_key}" "${known_hosts}"
printf '%s\n' "${HOST_LIFECYCLE_SSH_OPTIONS[@]}" | grep -Fxq 'StrictHostKeyChecking=yes'

host_lifecycle_prepare_ssh root@alias.example "${known_hosts}"
grep -Fq "alias.example ${trusted_key}" "${known_hosts}"

if host_lifecycle_prepare_ssh root@first.example "${known_hosts}" "SHA256:not-the-key"; then
  echo "a stored host key passed with the wrong expected fingerprint" >&2
  exit 1
fi

cat >"${test_dir}/bin/ssh-keyscan" <<EOF
#!/usr/bin/env bash
host=\${!#}
printf '%s %s\n' "\${host}" '${other_key}'
EOF
chmod +x "${test_dir}/bin/ssh-keyscan"
if host_lifecycle_prepare_ssh root@changed.example "${known_hosts}"; then
  echo "a changed host key was trusted through an existing alias" >&2
  exit 1
fi

if host_lifecycle_prepare_ssh operator@first.example "${known_hosts}" "${trusted_fingerprint}"; then
  echo "an unsupported SSH user was accepted" >&2
  exit 1
fi

source "${script_dir}/../scripts/vector-development-ssh.sh"
VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE=${known_hosts}
VECTOR_DEVELOPMENT_SSH_HOST_KEY_ALIAS=alias.example
vector_development_prepare_ssh root@192.0.2.10
printf '%s\n' "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" \
  | grep -Fxq 'HostKeyAlias=alias.example'

docker_log=${test_dir}/docker.log
identity_file=${test_dir}/id_ed25519
printf '%s\n' test-identity >"${identity_file}"
chmod 600 "${identity_file}"
cat >"${test_dir}/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == info ]]; then
  exit 0
fi
printf '%s\n' "$@" >"${DOCKER_LOG}"
EOF
chmod +x "${test_dir}/bin/docker"
export DOCKER_LOG=${docker_log}
VECTOR_DEVELOPMENT_IDENTITY_FILE=${identity_file} \
  VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE=${known_hosts} \
  VECTOR_DEVELOPMENT_SSH_HOST_KEY_ALIAS=alias.example \
  VECTOR_DEVELOPMENT_TAILNET_TARGET=root@192.0.2.10 \
  VECTOR_DEVELOPMENT_SKIP_HEALTH=1 \
  "${script_dir}/../scripts/rebuild-vector-development.sh"
grep -F 'StrictHostKeyChecking=yes' "${docker_log}" >/dev/null
grep -F 'HostKeyAlias=alias.example' "${docker_log}" >/dev/null
if grep -F 'StrictHostKeyChecking=accept-new' "${docker_log}" >/dev/null; then
  echo "the Docker rebuild accepted an unpinned Vector host key" >&2
  exit 1
fi

echo "host SSH verification tests passed"
