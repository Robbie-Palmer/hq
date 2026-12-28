#!/bin/sh
set -eu

config=${QBITTORRENT_CONFIG_PATH:-/config/qBittorrent/qBittorrent.conf}
mkdir -p "$(dirname "$config")"
touch "$config"

set_value() {
  key=$1
  value=$2
  temporary="${config}.tmp"
  QBITTORRENT_KEY="$key" QBITTORRENT_VALUE="$value" awk '
    BEGIN {
      key = ENVIRON["QBITTORRENT_KEY"]
      value = ENVIRON["QBITTORRENT_VALUE"]
      in_preferences = 0
      saw_preferences = 0
      set_value = 0
    }
    $0 == "[Preferences]" {
      in_preferences = 1
      saw_preferences = 1
      print
      next
    }
    /^\[/ {
      if (in_preferences && !set_value) {
        print key "=" value
        set_value = 1
      }
      in_preferences = 0
      print
      next
    }
    in_preferences && index($0, key "=") == 1 {
      print key "=" value
      set_value = 1
      next
    }
    { print }
    END {
      if (in_preferences && !set_value) {
        print key "=" value
      } else if (!saw_preferences) {
        if (NR > 0) print ""
        print "[Preferences]"
        print key "=" value
      }
    }
  ' "$config" >"$temporary"
  mv "$temporary" "$config"
}

# Gluetun updates qBittorrent through the loopback Web API whenever Proton
# assigns or removes a port. Only containers in this pod share loopback.
set_value 'WebUI\LocalHostAuth' false
set_value 'Connection\UPnP' false
