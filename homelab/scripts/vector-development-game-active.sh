#!/usr/bin/env bash
set -euo pipefail

if ! gaming_uid=$(id -u gaming); then
  echo "the gaming account is unavailable" >&2
  exit 2
fi

process_matches() {
  local pattern=${1:?process pattern is required}
  local status=0

  pgrep -u "${gaming_uid}" -f "${pattern}" >/dev/null || status=$?
  case ${status} in
    0) return 0 ;;
    1) return 1 ;;
    *)
      echo "could not inspect the gaming account processes" >&2
      exit 2
      ;;
  esac
}

if process_matches \
  '/bin/xenia-canary(-proton)?([[:space:]]|$)|xenia_canary\.exe'; then
  echo "Xenia Canary is running"
  exit 0
fi

for emulator in \
  azahar cemu dolphin-emu ppsspp retroarch rpcs3; do
  if process_matches "/bin/${emulator}([[:space:]]|$)"; then
    echo "${emulator} is running"
    exit 0
  fi
done

exit 1
