#!/bin/sh
set -eu

# Native sidecar startup must wait until Gluetun has installed its kill switch,
# but pod readiness must not depend on the remote VPN being available. The
# qBittorrent WebUI remains reachable through the LoadBalancer while the
# OUTPUT policy continues to block non-tunnel acquisition traffic.
iptables -S OUTPUT | grep -qx -- "-P OUTPUT DROP"
exec iptables -C INPUT -i eth0 -p tcp --dport 8080 -j ACCEPT
