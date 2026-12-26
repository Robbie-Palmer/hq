#!/bin/sh
set -eu

hold_file="${GLUETUN_TUNNEL_HOLD_FILE:-/tmp/gluetun/hold-tunnel-down}"
if [ -e "$hold_file" ]; then
  exit 1
fi

ip link show tun0 >/dev/null
ip link set tun0 up
exec /gluetun-entrypoint healthcheck
