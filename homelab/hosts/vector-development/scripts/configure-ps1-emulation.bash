#!/usr/bin/env bash
set -euo pipefail

gaming_home=${1:?gaming home is required}
expected_bios_sha256=${2:?expected PS1 BIOS SHA-256 is required}
source_bios=${gaming_home}/.config/rpcs3/dev_flash/ps1emu/ps1_rom.bin
retroarch_system=${gaming_home}/.config/retroarch/system
source_saves=${gaming_home}/.config/retroarch/saves/PCSX-ReARMed
destination_saves=${gaming_home}/.config/retroarch/saves/Beetle\ PSX

if [[ ! -f ${source_bios} ]]; then
  echo "the PS3-derived PS1 BIOS is missing: ${source_bios}" >&2
  exit 1
fi

actual_bios_sha256=$(sha256sum "${source_bios}" | cut -d' ' -f1)
if [[ ${actual_bios_sha256} != "${expected_bios_sha256}" ]]; then
  echo "the PS3-derived PS1 BIOS checksum is unexpected" >&2
  exit 1
fi

install -d -m 0755 "${retroarch_system}"
install -m 0644 "${source_bios}" "${retroarch_system}/ps1_rom.bin"
install -d -m 0750 "${destination_saves}"

if [[ -d ${source_saves} ]]; then
  while IFS= read -r -d '' source_save; do
    destination_save=${destination_saves}/${source_save##*/}
    if [[ ! -e ${destination_save} ]]; then
      partial_save=${destination_save}.partial
      install -m 0640 "${source_save}" "${partial_save}"
      mv -n -- "${partial_save}" "${destination_save}"
      rm -f -- "${partial_save}"
    fi
  done < <(find "${source_saves}" -maxdepth 1 -type f -name '*.srm' -print0)
fi
