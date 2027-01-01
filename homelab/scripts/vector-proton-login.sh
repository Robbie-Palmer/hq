#!/usr/bin/env bash
set -euo pipefail

target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "${script_dir}/vector-development-ssh.sh"
vector_development_prepare_ssh "$target"
remote=(ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "$target")

[[ -t 0 ]] || { echo "Start this task in a private terminal." >&2; exit 1; }
[[ $("${remote[@]}" hostname) == vector-development ]]
case ${1:-} in
  pass|renew)
    command='proton-agent enrol t3-vector && proton-agent check'
    if [[ $1 == renew ]]; then command='proton-agent renew'; fi
    read -r -p "Press Enter when ready to approve Vector's Proton Pass sign-in (10 minutes). "
    "${remote[@]}" "su - robbie -c '$command'" 2>&1 |
      while IFS= read -r line || [[ -n $line ]]; do
        case $line in
          https://account.proton.me/*)
            if command -v gio >/dev/null && gio open "$line" >/dev/null 2>&1; then
              echo "Approve the Proton Pass CLI sign-in in your browser."
            elif [[ $OSTYPE == darwin* ]] && open "$line" >/dev/null 2>&1; then
              echo "Approve the Proton Pass CLI sign-in in your browser."
            else
              printf 'Open this private sign-in link in your browser\n%s\n' "$line"
            fi
            ;;
          *) printf '%s\n' "$line" ;;
        esac
      done
    exit 0
    ;;
  bridge) ;;
  *) echo "Expected pass, renew or bridge." >&2; exit 2 ;;
esac

"${remote[@]}" test -x /etc/profiles/per-user/robbie/bin/proton-bridge-session
if "${remote[@]}" systemctl is-active --quiet vector-proton-bridge; then
  echo "Bridge is already running. Stop vector-proton-bridge before reauthenticating." >&2
  exit 1
fi

echo "In Proton Mail Bridge enter login, follow Proton's prompts, then enter exit."
echo "Keep passwords and verification codes in this terminal."
ssh -t "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "$target" "su - robbie -c 'proton-bridge-session login'"
read -r -p "Did Bridge confirm the account was added? Start it now and at boot? [y/N] " answer
case "$answer" in
  y|Y|yes)
    "${remote[@]}" "su - robbie -c 'touch ~/.local/share/homelab/mail-bridge/enabled' && systemctl start vector-proton-bridge"
    "${remote[@]}" systemctl is-active vector-proton-bridge
    ;;
  *) echo "Left Bridge stopped. Boot settings are unchanged." ;;
esac
