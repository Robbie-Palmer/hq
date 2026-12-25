#!/usr/bin/env bash
set -euo pipefail

controller_t3_home=${T3CODE_HOME:-/data/home/.t3}
controller_bootstrap_directory=${T3_CONTROLLER_BOOTSTRAP_DIRECTORY:-/var/run/t3-controller/bootstrap}
controller_bootstrap_file=${controller_bootstrap_directory}/token
controller_bootstrap_expiry_file=${controller_bootstrap_directory}/expires-at
controller_token_directory=${T3_CONTROLLER_TOKEN_DIRECTORY:-/var/run/t3-controller/runtime}
controller_token_file=${controller_token_directory}/token
controller_expiry_file=${controller_token_directory}/expires-at
controller_mint_script=${T3_CONTROLLER_TOKEN_MINT_SCRIPT:-/opt/agent-coordinator/mint-controller-token}
bootstrap_ttl_seconds=31536000
rotation_interval_seconds=${T3_CONTROLLER_ROTATION_INTERVAL_SECONDS:-2160000}
token_retry_seconds=${T3_CONTROLLER_TOKEN_RETRY_SECONDS:-2}

if [[ ! ${rotation_interval_seconds} =~ ^[1-9][0-9]*$ ]]; then
  echo "T3_CONTROLLER_ROTATION_INTERVAL_SECONDS must be a positive integer" >&2
  exit 2
fi
if [[ ! ${token_retry_seconds} =~ ^[1-9][0-9]*$ ]]; then
  echo "T3_CONTROLLER_TOKEN_RETRY_SECONDS must be a positive integer" >&2
  exit 2
fi

child_pid=

terminate() {
  local status=$1

  trap - INT TERM
  if [[ -n ${child_pid} ]]; then
    kill -TERM "${child_pid}" 2>/dev/null || true
    wait "${child_pid}" 2>/dev/null || true
  fi
  exit "${status}"
}

trap 'terminate 130' INT
trap 'terminate 143' TERM

credential_is_valid() {
  local token_file=$1
  local expiry_file=$2
  [[ -s ${token_file} && -s ${expiry_file} ]] || return 1
  local expires_at
  expires_at=$(<"${expiry_file}")
  [[ ${expires_at} =~ ^[0-9]+$ ]] || return 1
  (( expires_at > $(date +%s) ))
}

issue_bootstrap_token() {
  local issued_at expires_at token_temporary expiry_temporary
  issued_at=$(date +%s)
  expires_at=$((issued_at + bootstrap_ttl_seconds))
  token_temporary=$(mktemp "${controller_bootstrap_directory}/.token.XXXXXX")
  expiry_temporary=$(mktemp "${controller_bootstrap_directory}/.expires-at.XXXXXX")
  trap 'rm -f -- "${token_temporary:-}" "${expiry_temporary:-}"' RETURN

  t3 auth session issue \
    --base-dir "${controller_t3_home}" \
    --ttl 365d \
    --label severe-vulnerability-controller-issuer \
    --subject severe-vulnerability-controller-issuer \
    --scope access:write \
    --scope orchestration:read \
    --scope orchestration:operate \
    --token-only >"${token_temporary}" &
  child_pid=$!
  local issue_status
  if wait "${child_pid}"; then
    issue_status=0
  else
    issue_status=$?
  fi
  child_pid=
  (( issue_status == 0 )) || return "${issue_status}"
  [[ -s ${token_temporary} ]] || return 1
  printf '%s\n' "${expires_at}" >"${expiry_temporary}"
  chmod 0600 "${token_temporary}" "${expiry_temporary}"
  mv -f -- "${expiry_temporary}" "${controller_bootstrap_expiry_file}"
  mv -f -- "${token_temporary}" "${controller_bootstrap_file}"
  trap - RETURN
}

mint_controller_token() {
  node "${controller_mint_script}" &
  child_pid=$!
  local mint_status
  if wait "${child_pid}"; then
    mint_status=0
  else
    mint_status=$?
  fi
  child_pid=
  return "${mint_status}"
}

next_rotation_delay() {
  local bootstrap_expires controller_expires earliest_expires now remaining delay
  bootstrap_expires=$(<"${controller_bootstrap_expiry_file}")
  controller_expires=$(<"${controller_expiry_file}")
  [[ ${bootstrap_expires} =~ ^[0-9]+$ && ${controller_expires} =~ ^[0-9]+$ ]] || return 1
  earliest_expires=${bootstrap_expires}
  (( controller_expires >= earliest_expires )) || earliest_expires=${controller_expires}
  now=$(date +%s)
  remaining=$((earliest_expires - now))
  (( remaining > 2 )) || {
    printf '1\n'
    return
  }
  delay=$((remaining / 2))
  (( delay <= rotation_interval_seconds )) || delay=${rotation_interval_seconds}
  printf '%s\n' "${delay}"
}

sleep_interruptibly() {
  sleep "$1" &
  child_pid=$!
  wait "${child_pid}"
  child_pid=
}

case ${1:-run} in
  bootstrap)
    # Kubernetes owns an emptyDir mount root. The pod fsGroup makes it writable,
    # but the non-root T3 process cannot chmod the mount itself.
    mkdir -p "${controller_bootstrap_directory}"
    issue_bootstrap_token
    ;;
  bootstrap-health)
    credential_is_valid "${controller_bootstrap_file}" "${controller_bootstrap_expiry_file}"
    ;;
  health)
    credential_is_valid "${controller_token_file}" "${controller_expiry_file}"
    ;;
  run)
    install -d -m 0700 "${controller_token_directory}"
    while true; do
      if mint_controller_token; then
        sleep_interruptibly "$(next_rotation_delay)"
      else
        echo "T3 Code controller token issuance failed; retaining the current token" >&2
        sleep_interruptibly "${token_retry_seconds}"
      fi
    done
    ;;
  *)
    echo "usage: issue-controller-token.sh [bootstrap|bootstrap-health|run|health]" >&2
    exit 64
    ;;
esac
