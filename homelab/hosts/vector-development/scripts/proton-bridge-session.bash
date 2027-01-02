# Keep unattended Bridge state separate from the desktop login keyring.
umask 077
state="$HOME/.local/share/homelab/mail-bridge"
key="$state/keyring.cred"
case ${1:-} in
  login)
    [[ -t 0 ]] || { echo 'Bridge login needs a private terminal.' >&2; exit 1; }
    mkdir -p "$state"
    if [[ ! -e $key ]]; then
      if [[ -d $state/data/keyrings ]]; then
        echo 'Missing Bridge keyring credential. Recover the original before continuing.' >&2
        exit 1
      fi
      head -c 32 /dev/urandom | base64 -w0 |
        systemd-creds encrypt --user --with-key=host --name=bridge-keyring - "$key"
    fi
    mode=--cli
    ;;
  serve)
    test -f "$key"
    mode=--noninteractive
    ;;
  *) echo 'Usage: proton-bridge-session login | serve' >&2; exit 2 ;;
esac

export HOME="$state" XDG_CONFIG_HOME="$state/config" XDG_CACHE_HOME="$state/cache" XDG_DATA_HOME="$state/data"
unset DISPLAY WAYLAND_DISPLAY GNOME_KEYRING_CONTROL DBUS_SESSION_BUS_ADDRESS
runtime=$(mktemp -d)
trap 'rm -rf -- "$runtime"' EXIT
export XDG_RUNTIME_DIR="$runtime"
# Expand the private session environment in the child on the new bus.
# shellcheck disable=SC2016
dbus-run-session -- bash -euo pipefail -c '
  systemd-creds decrypt --user --refuse-null --name=bridge-keyring "$HOME/keyring.cred" - |
    gnome-keyring-daemon --unlock --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring" >/dev/null
  exec protonmail-bridge "$1"
' bridge "$mode"
