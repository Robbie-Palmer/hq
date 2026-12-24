#!/usr/bin/env bash
set -euo pipefail

controller_t3_home=${T3CODE_HOME:-/data/home/.t3}
controller_token_directory=${T3_CONTROLLER_TOKEN_DIRECTORY:-/var/run/t3-controller/runtime}
controller_token_file=${controller_token_directory}/token
controller_expiry_file=${controller_token_directory}/expires-at
token_ttl_seconds=86400
rotation_interval_seconds=79200
token_retry_seconds=${T3_CONTROLLER_TOKEN_RETRY_SECONDS:-2}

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

token_is_valid() {
  [[ -s ${controller_token_file} && -s ${controller_expiry_file} ]] || return 1
  local expires_at
  expires_at=$(<"${controller_expiry_file}")
  [[ ${expires_at} =~ ^[0-9]+$ ]] || return 1
  (( expires_at > $(date +%s) ))
}

issue_token() {
  local issued_at expires_at token_temporary expiry_temporary
  issued_at=$(date +%s)
  expires_at=$((issued_at + token_ttl_seconds))
  token_temporary=$(mktemp "${controller_token_directory}/.token.XXXXXX")
  expiry_temporary=$(mktemp "${controller_token_directory}/.expires-at.XXXXXX")
  trap 'rm -f -- "${token_temporary:-}" "${expiry_temporary:-}"' RETURN

  t3 auth session issue \
    --base-dir "${controller_t3_home}" \
    --ttl 24h \
    --label severe-vulnerability-controller \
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
  mv -f -- "${expiry_temporary}" "${controller_expiry_file}"
  mv -f -- "${token_temporary}" "${controller_token_file}"
  trap - RETURN
}

sleep_interruptibly() {
  sleep "$1" &
  child_pid=$!
  wait "${child_pid}"
  child_pid=
}

case ${1:-run} in
  health)
    token_is_valid
    ;;
  run)
    install -d -m 0700 "${controller_token_directory}"
    while true; do
      if issue_token; then
        sleep_interruptibly "${rotation_interval_seconds}"
      else
        echo "T3 Code controller token issuance failed; retaining the current token" >&2
        sleep_interruptibly "${token_retry_seconds}"
      fi
    done
    ;;
  *)
    echo "usage: issue-controller-token.sh [run|health]" >&2
    exit 64
    ;;
esac
