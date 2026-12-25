#!/usr/bin/env bash

host_ssh_script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "${host_ssh_script_dir}/host-ssh.sh"
unset host_ssh_script_dir

vector_development_prepare_ssh() {
  local target=${1:?vector-development SSH target is required}
  local identity_file=${VECTOR_DEVELOPMENT_IDENTITY_FILE:-}
  local host_key_alias=${VECTOR_DEVELOPMENT_SSH_HOST_KEY_ALIAS:-}
  local trust_target=${target}

  if [[ -n ${host_key_alias} ]]; then
    if [[ ! ${host_key_alias} =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
      echo "Vector SSH host-key alias is invalid" >&2
      return 1
    fi
    trust_target=root@${host_key_alias}
  fi

  VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE=${VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE:-${HOME}/.ssh/personal-site-vector-development-known_hosts}
  host_lifecycle_prepare_ssh \
    "${trust_target}" \
    "${VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE}" \
    "${VECTOR_DEVELOPMENT_HOST_KEY_SHA256:-}"
  VECTOR_DEVELOPMENT_SSH_OPTIONS=(
    "${HOST_LIFECYCLE_SSH_OPTIONS[@]}"
  )
  if [[ -n ${host_key_alias} ]]; then
    VECTOR_DEVELOPMENT_SSH_OPTIONS+=(
      -o "HostKeyAlias=${host_key_alias}"
    )
  fi
  if [[ -n ${identity_file} ]]; then
    if [[ ! -r ${identity_file} ]]; then
      echo "cannot read Vector SSH identity ${identity_file}" >&2
      return 1
    fi
    VECTOR_DEVELOPMENT_SSH_OPTIONS+=(
      -i "${identity_file}"
      -o IdentitiesOnly=yes
    )
  fi
}
