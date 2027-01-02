#!/usr/bin/env bash
set -euo pipefail

launcher=$(cd "$(dirname "$0")/.." && pwd)/../nix/scripts/proton-agent.sh
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export TMPDIR="$fixture"
export HOME="$fixture/home"
export PROTON_AGENT_STORE=desktop
export PATH="$fixture:$PATH"
export PROTON_PASS_PERSONAL_ACCESS_TOKEN=unrelated
cat >"$fixture/pass-cli" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ "$PROTON_PASS_SESSION_DIR" == "$TMPDIR"/proton-agent.* ]]
echo "$1" >>"$TMPDIR/events"
case "$1" in
  login)
    [[ ${PROTON_PASS_PERSONAL_ACCESS_TOKEN:-} != unrelated ]]
    if [[ ${PROTON_PASS_PERSONAL_ACCESS_TOKEN:-} == pst_new::key ]]; then touch "$TMPDIR/rechecked"; fi
    [[ ${PROTON_PASS_PERSONAL_ACCESS_TOKEN:-} != revoked ]] ;;
  info)
    if [[ -f "$TMPDIR/missing" ]]; then echo '{}'; else echo '{"personal_access_token_name": "[Agent] test"}'; fi ;;
  agent)
    case "$*" in
      'agent create test --expiration 1m') echo '{"token":"pst_dummy::key"}' ;;
      'agent access grant test --vault-name Agent access --role viewer') ;;
      'agent delete test') touch "$TMPDIR/revoked" ;;
      'agent renew test --expiration 1m --output human') echo 'pst_new::key' ;;
      *) exit 2 ;;
    esac ;;
  run)
    [[ -z ${PROTON_PASS_PERSONAL_ACCESS_TOKEN+x} && -n $PROTON_PASS_AGENT_REASON ]]
    [[ $2 == -- ]]
    if [[ ${CANARY:-} == 'pass://Agent access/Canary/password' ]]; then
      export CANARY=resolved
    fi
    shift 2
    exec "$@" ;;
  logout) ;;
  *) exit 2 ;;
esac
MOCK
cat >"$fixture/secret-tool" <<'MOCK'
#!/usr/bin/env bash
set -eu
case "$1" in
  lookup) cat "$TMPDIR/token" ;;
  store) [[ ! -e "$TMPDIR/fail" ]] && cat >"$TMPDIR/token" ;;
  *) exit 2 ;;
esac
MOCK
cat >"$fixture/security" <<'MOCK'
#!/usr/bin/env bash
set -eu
case "$1" in
  find-generic-password) cat "$TMPDIR/token" ;;
  -i) [[ ! -e "$TMPDIR/fail" ]] && sed -n 's/.* -w "\(.*\)"$/\1/p' >"$TMPDIR/token" ;;
  *) exit 2 ;;
esac
MOCK
cat >"$fixture/systemd-creds" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ $PROTON_PASS_LINUX_KEYRING == kernel ]]
file="$HOME/.local/share/homelab/proton-agent.cred"
case "$1" in
  encrypt)
    [[ "$*" == "encrypt --user --with-key=host --name=homelab.proton-agent - $file" ]]
    case $(cat) in
      pst_dummy::key) printf sealed >"$file" ;;
      pst_new::key) printf updated >"$file" ;;
      *) exit 1 ;;
    esac ;;
  decrypt)
    [[ "$*" == "decrypt --user --refuse-null --name=homelab.proton-agent $file -" ]]
    case $(cat "$file") in
      sealed) printf pst_dummy::key ;;
      updated) printf pst_new::key ;;
      *) exit 1 ;;
    esac ;;
  *) exit 2 ;;
esac
MOCK
chmod +x "$fixture"/{pass-cli,secret-tool,security,systemd-creds}
if "$launcher" check >/dev/null 2>&1; then exit 1; fi
if grep -q login "$fixture/events"; then exit 1; fi
"$launcher" enrol test >"$fixture/output"
[[ $(cat "$fixture/token") == pst_dummy::key ]]
"$launcher" check >>"$fixture/output"
touch "$fixture/missing"
if "$launcher" renew >>"$fixture/output" 2>&1; then exit 1; fi
[[ $(cat "$fixture/token") == pst_dummy::key ]]
rm "$fixture/missing"
"$launcher" renew >>"$fixture/output"
[[ $(cat "$fixture/token") == pst_new::key && -e $fixture/rechecked ]]
rm "$fixture/rechecked"
if grep -q 'pst_' "$fixture/output"; then exit 1; fi
result=0
"$launcher" run 'Check exit status' /bin/sh -c 'exit 23' || result=$?
[[ $result == 23 && $(tail -1 "$fixture/events") == logout ]]
echo revoked >"$fixture/token"
if "$launcher" run 'Must fail closed' touch "$fixture/unexpected"; then exit 1; fi
[[ ! -e "$fixture/unexpected" ]]
touch "$fixture/fail"
echo 'pst_dummy::key' >"$fixture/token"
if "$launcher" renew >>"$fixture/output" 2>&1; then exit 1; fi
[[ ! -e "$fixture/revoked" ]]
if "$launcher" enrol test >/dev/null 2>&1; then exit 1; fi
[[ -f "$fixture/revoked" ]]
export PROTON_AGENT_STORE=systemd
{
  "$launcher" enrol test
  "$launcher" check
  "$launcher" renew
} >>"$fixture/output"
[[ -f $fixture/rechecked ]]
echo invalid >"$HOME/.local/share/homelab/proton-agent.cred"
if "$launcher" check >/dev/null 2>&1; then exit 1; fi
if grep -q 'pst_' "$fixture/output"; then exit 1; fi
if compgen -G "$fixture/proton-agent.*" >/dev/null; then exit 1; fi
echo "Proton agent isolation and failure checks passed"
