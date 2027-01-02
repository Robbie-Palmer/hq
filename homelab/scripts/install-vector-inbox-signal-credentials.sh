#!/usr/bin/env bash
# Run on Vector during an approved operator session. Never output either input.
set +x
set -euo pipefail
umask 077
ulimit -c 0

[[ $(hostname) == vector-development && $(id -u) == 0 ]]
[[ $(id -u robbie) == 1000 ]]
systemctl is-active --quiet vector-proton-bridge.service
systemctl is-active --quiet vector-inbox-signal.socket
source_dir=/run/user/1000/inbox-signal
target=/var/lib/vector-inbox-signal

[[ ! -e $target && ! -L $target ]] || {
  echo "Revoke the existing credentials before provisioning." >&2
  exit 1
}
for dir in /run/user/1000 "$source_dir"; do
  [[ ! -L $dir && -d $dir && $(stat -c %u:%a "$dir") == 1000:700 ]]
done

stage=$(mktemp -d /var/lib/.vector-inbox-signal.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
for name in bridge.pem bridge.netrc; do
  input=$source_dir/$name
  [[ ! -L $input && -f $input && -s $input ]]
  [[ $(stat -c %u:%a:%h "$input") == 1000:600:1 && $(stat -c %s "$input") -le 16384 ]]
  # Only the operator reads the runtime file. No plaintext crosses SSH.
  runuser -u robbie -- cat "$input" |
    systemd-creds encrypt --with-key=host --name="$name" - "$stage/$name.cred"
  chmod 600 "$stage/$name.cred"
  systemd-creds decrypt --refuse-null --name="$name" "$stage/$name.cred" - |
    cmp --silent - <(runuser -u robbie -- cat "$input")
done
mv -T -n "$stage" "$target"
[[ ! -e $stage ]]
trap - EXIT
echo INSTALLED
