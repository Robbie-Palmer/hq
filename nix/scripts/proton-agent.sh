#!/usr/bin/env bash
# Use a separate Pass session for each invocation, including enrolment.
set +x
set -euo pipefail
umask 077

usage() {
  echo 'Usage: proton-agent enrol NAME | renew | check | run "audit reason" COMMAND [ARG ...]' >&2
  exit 2
}

case ${1:-} in
  enrol) [[ $# == 2 && $2 =~ ^[a-zA-Z0-9_-]+$ ]] || usage ;;
  check|renew) [[ $# == 1 ]] || usage ;;
  run) [[ $# -ge 3 && -n $2 ]] || usage ;;
  *) usage ;;
esac

unset token PROTON_PASS_PERSONAL_ACCESS_TOKEN PROTON_PASS_AGENT_REASON
export PROTON_PASS_KEY_PROVIDER=keyring PROTON_PASS_LINUX_KEYRING=dbus
export PROTON_PASS_NO_UPDATE_CHECK=1
vault='Agent access'
service=homelab.proton-agent
account=$(id -un)
[[ $account =~ ^[a-zA-Z0-9._-]+$ ]] || exit 1
credential="$HOME/.local/share/homelab/proton-agent.cred"
if [[ ${PROTON_AGENT_STORE:-desktop} == systemd ]]; then
  # Vector has a graphical gaming session without an operator session.
  # Neither the persistent token nor the CLI session needs a desktop bus.
  export PROTON_PASS_LINUX_KEYRING=kernel
fi

read_token() {
  if [[ ${PROTON_AGENT_STORE:-desktop} == systemd ]]; then
    systemd-creds decrypt --user --refuse-null --name="$service" "$credential" -
  elif [[ $OSTYPE == darwin* ]]; then
    security find-generic-password -s "$service" -a "$account" -w
  else
    secret-tool lookup application "$service" user "$account"
  fi
}

save_token() {
  local agent_name=$1
  # Restrict the alphabet before feeding the macOS security command interpreter.
  [[ $token =~ ^pst_[A-Za-z0-9+/=_-]+::[A-Za-z0-9+/=_-]+$ ]] || return 1
  if [[ ${PROTON_AGENT_STORE:-desktop} == systemd ]]; then
    mkdir -p "${credential%/*}" || return 1
    printf %s "$token" | systemd-creds encrypt --user --with-key=host --name="$service" - "$credential" || return 1
  elif [[ $OSTYPE == darwin* ]]; then
    printf 'add-generic-password -U -s %s -a "%s" -w "%s"\n' "$service" "$account" "$token" |
      security -i >/dev/null 2>&1 || return 1
  else
    printf %s "$token" | secret-tool store --label="Proton Pass agent ($agent_name)" application "$service" user "$account" || return 1
  fi
  [[ $(read_token) == "$token" ]]
}

session=$(mktemp -d "${TMPDIR:-/tmp}/proton-agent.XXXXXXXX")
export PROTON_PASS_SESSION_DIR="$session"
cleanup() {
  pass-cli logout --force >/dev/null 2>&1 || true
  rm -rf -- "$session"
}
trap cleanup EXIT

if [[ $1 == enrol ]]; then
  pass-cli login
  # New agents have no grants. Add just the dedicated vault, read-only.
  response=$(pass-cli agent create "$2" --expiration 1m)
  token=$(printf '%s' "$response" | grep -Eo 'pst_[A-Za-z0-9+/=_-]+::[A-Za-z0-9+/=_-]+' || true)
  unset response
  if ! pass-cli agent access grant "$2" --vault-name "$vault" --role viewer >/dev/null ||
    ! save_token "$2"; then
    pass-cli agent delete "$2" >/dev/null
    echo "Could not enrol $2. Check your vault and desktop keyring." >&2
    exit 1
  fi
  echo "Enrolled $2 for one month. Run proton-agent check."
  exit 0
fi

token=$(read_token) || { echo 'Check local credential access or enrol this host.' >&2; exit 1; }
[[ -n $token ]] || exit 1
login_agent() {
  PROTON_PASS_PERSONAL_ACCESS_TOKEN="$token" pass-cli login >/dev/null
  unset token
}
login_agent
if [[ $1 == renew ]]; then
  # Bind rotation to the agent this machine actually authenticated as.
  name=$(pass-cli info --output json |
    sed -nE 's/.*"personal_access_token_name"[[:space:]]*:[[:space:]]*"\[Agent\] ([a-zA-Z0-9_-]+)".*/\1/p')
  [[ $name =~ ^[a-zA-Z0-9_-]+$ ]] || { echo 'Could not identify the local agent.' >&2; exit 1; }
  pass-cli logout --force >/dev/null
  echo "Approve the owner sign-in to renew $name for one month."
  pass-cli login
  token=$(pass-cli agent renew "$name" --expiration 1m --output human)
  if ! save_token "$name"; then
    echo "Could not save the rotated token. Revoke $name in Pass and enrol again." >&2
    exit 1
  fi
  pass-cli logout --force >/dev/null
  login_agent
fi
if [[ $1 == check || $1 == renew ]]; then
  export PROTON_PASS_AGENT_REASON='Verify the synthetic login in the agent vault'
  export CANARY="pass://$vault/Canary/password"
  # The child shell checks the resolved value without printing it.
  # shellcheck disable=SC2016
  pass-cli run -- /bin/sh -c 'case "$CANARY" in ""|pass://*) exit 1;; esac'
  echo 'Agent can resolve the test login.'
else
  export PROTON_PASS_AGENT_REASON="$2"
  shift 2
  pass-cli run -- "$@"
fi
