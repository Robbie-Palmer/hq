#!/usr/bin/env bash
set -euo pipefail

if [[ $(id -un) != gaming ]]; then
  echo "emulator saves must be backed up by the gaming account" >&2
  exit 1
fi

if pgrep -u "$(id -u)" -f '/xenia-canary-[^/]*/bin/xenia-canary|xenia_canary\.exe' >/dev/null; then
  echo "skipping save backup while Xenia Canary is running"
  exit 0
fi

for emulator in \
  azahar Cemu dolphin-emu ppsspp retroarch rpcs3; do
  if pgrep -u "$(id -u)" -f "/bin/${emulator}([[:space:]]|$)" >/dev/null; then
    echo "skipping save backup while ${emulator} is running"
    exit 0
  fi
done

backup_root=${HOME}/SaveBackups/automatic
manifest=$(mktemp)
partial_archive=
trap 'rm -f -- "${manifest}" "${partial_archive}"' EXIT

add_path() {
  local path=$1
  if [[ -e ${path} ]]; then
    printf '%s\0' "${path}" >>"${manifest}"
  fi
}

cd "${HOME}"
add_path .config/retroarch/saves
add_path .config/retroarch/states
add_path .local/share/dolphin-emu/GC
add_path .local/share/dolphin-emu/Wii/title
add_path .config/ppsspp/PSP/SAVEDATA
add_path .local/share/Cemu/mlc01/usr/save
add_path .local/share/xenia-canary/content

shopt -s nullglob
for path in \
  .local/share/azahar-emu/sdmc/Nintendo\ 3DS/*/*/title/*/*/data \
  .config/rpcs3/dev_hdd0/home/*/savedata \
  .config/rpcs3/dev_hdd0/home/*/trophy; do
  add_path "${path}"
done

if [[ -d ROMs ]]; then
  find ROMs -type f \
    \( -iname '*.dsv' -o -iname '*.mcd' -o -iname '*.mcr' \
    -o -iname '*.sav' -o -iname '*.srm' -o -iname '*.state' \
    -o -iname '*.state[0-9]' \) -print0 >>"${manifest}"
fi

if [[ ! -s ${manifest} ]]; then
  echo "no emulator saves exist yet"
  exit 0
fi

install -d -m 0750 "${backup_root}"
timestamp=$(date --utc +%Y%m%dT%H%M%SZ)
archive=${backup_root}/${timestamp}.tar.zst
partial_archive=${archive}.partial

tar --create --zstd --file "${partial_archive}" \
  --null --files-from "${manifest}"
mv -- "${partial_archive}" "${archive}"
partial_archive=

find "${backup_root}" -maxdepth 1 -type f -name '*.tar.zst' \
  -mtime +30 -delete
echo "saved emulator backup ${archive}"
