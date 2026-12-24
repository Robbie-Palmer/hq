#!/usr/bin/env bash
set -euo pipefail

if ! gaming_uid=$(id -u gaming); then
  echo "the gaming account is unavailable" >&2
  exit 2
fi

if pgrep -u "${gaming_uid}" -f \
  '/bin/xenia-canary(-proton)?([[:space:]]|$)|xenia_canary\.exe' >/dev/null; then
  echo "Xenia Canary is running"
  exit 0
fi

for emulator in \
  azahar cemu dolphin-emu ppsspp retroarch rpcs3; do
  if pgrep -u "${gaming_uid}" -f "/bin/${emulator}([[:space:]]|$)" >/dev/null; then
    echo "${emulator} is running"
    exit 0
  fi
done

exit 1
