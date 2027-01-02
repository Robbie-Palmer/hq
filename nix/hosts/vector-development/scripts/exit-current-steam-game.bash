#!/usr/bin/env bash

set -euo pipefail

while read -r supervisor_pid; do
  if [[ -n "${supervisor_pid}" ]]; then
    kill -TERM "${supervisor_pid}"
  fi
done < <(
  ps -u gaming -o pid=,args= |
    awk '$2 ~ /\/steam-runtime-supervisor$/ && /SteamLaunch AppId=/ { print $1 }'
)
