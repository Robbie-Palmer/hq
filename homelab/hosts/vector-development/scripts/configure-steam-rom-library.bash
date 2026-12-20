#!/usr/bin/env bash
set -euo pipefail

config_source=${1:?Steam ROM Manager parser configuration is required}
settings_source=${2:?Steam ROM Manager settings are required}
melonds_options_source=${3:?melonDS DS core options are required}

if [[ $(id -un) != gaming ]]; then
  echo "the Steam ROM library must be configured by the gaming account" >&2
  exit 1
fi

rom_root=${HOME}/ROMs
incoming_directory=${rom_root}/dolphin-incoming
gamecube_directory=${rom_root}/gamecube
gamecube_multi_disc_directory=${rom_root}/gamecube-multi-disc/metal-gear-solid-the-twin-snakes
wii_directory=${rom_root}/wii
test_directory=${rom_root}/tests
dreamcast_directory=${rom_root}/dreamcast
ps2_directory=${rom_root}/ps2
ps3_directory=${rom_root}/ps3
psp_directory=${rom_root}/psp
wiiu_directory=${rom_root}/wiiu
xbox360_directory=${rom_root}/xbox360
n64_directory=${rom_root}/n64
n64_originals_directory=${rom_root}/n64-originals/donkey-kong-64
n64_mods_directory=${rom_root}/n64-mods
n64_tag_anywhere_directory=${n64_mods_directory}/tag-anywhere
n64_randomizer_directory=${n64_mods_directory}/randomizer
n64_variants_directory=${rom_root}/variants/n64
srm_user_data=${HOME}/.config/steam-rom-manager/userData
library_state_file=${srm_user_data}/vector-library-state.sha256
melonds_options_directory=${HOME}/.config/retroarch/config/melonDS\ DS

install -d -m 0750 \
  "${gamecube_directory}" \
  "${gamecube_multi_disc_directory}/disc-1" \
  "${gamecube_multi_disc_directory}/disc-2" \
  "${wii_directory}" \
  "${test_directory}" \
  "${dreamcast_directory}" \
  "${ps2_directory}" \
  "${ps3_directory}" \
  "${psp_directory}" \
  "${wiiu_directory}" \
  "${xbox360_directory}" \
  "${n64_originals_directory}" \
  "${n64_tag_anywhere_directory}" \
  "${n64_randomizer_directory}" \
  "${n64_variants_directory}" \
  "${melonds_options_directory}" \
  "${srm_user_data}"

move_if_present() {
  local source=$1
  local destination=$2

  if [[ ! -e ${source} ]]; then
    return
  fi
  if [[ -e ${destination} ]]; then
    echo "refusing to overwrite existing ROM: ${destination}" >&2
    exit 1
  fi
  mv -- "${source}" "${destination}"
}

move_retroarch_rom_if_present() {
  local source=$1
  local destination=$2
  local source_stem
  local destination_stem
  local data_directory
  local data_file
  local data_destination

  if [[ ! -e ${source} ]]; then
    return
  fi

  source_stem=$(basename -- "${source%.*}")
  destination_stem=$(basename -- "${destination%.*}")
  for data_directory in \
    "${HOME}/.config/retroarch/saves" \
    "${HOME}/.config/retroarch/states"; do
    [[ -d ${data_directory} ]] || continue
    while IFS= read -r -d '' data_file; do
      data_destination=${data_directory}/${destination_stem}${data_file#"${data_directory}/${source_stem}"}
      if [[ -e ${data_destination} ]]; then
        echo "refusing to overwrite existing RetroArch data: ${data_destination}" >&2
        exit 1
      fi
    done < <(find "${data_directory}" -maxdepth 1 -type f -name "${source_stem}.*" -print0)
  done

  move_if_present "${source}" "${destination}"

  for data_directory in \
    "${HOME}/.config/retroarch/saves" \
    "${HOME}/.config/retroarch/states"; do
    [[ -d ${data_directory} ]] || continue
    while IFS= read -r -d '' data_file; do
      data_destination=${data_directory}/${destination_stem}${data_file#"${data_directory}/${source_stem}"}
      mv -- "${data_file}" "${data_destination}"
    done < <(find "${data_directory}" -maxdepth 1 -type f -name "${source_stem}.*" -print0)
  done
}

if [[ -d ${incoming_directory} ]]; then
  while IFS= read -r -d '' image; do
    metadata=$(dolphin-tool header --json --input "${image}")
    destination_directory=${gamecube_directory}
    if jq -e 'has("title_id")' <<<"${metadata}" >/dev/null; then
      destination_directory=${wii_directory}
    fi
    destination=${destination_directory}/$(basename -- "${image}")
    if [[ -e ${destination} ]]; then
      echo "refusing to overwrite existing disc image: ${destination}" >&2
      exit 1
    fi
    mv -- "${image}" "${destination}"
  done < <(
    find "${incoming_directory}" -maxdepth 1 -type f \
      \( -iname '*.ciso' -o -iname '*.gcm' -o -iname '*.gcz' \
      -o -iname '*.iso' -o -iname '*.rvz' -o -iname '*.wad' \
      -o -iname '*.wbfs' -o -iname '*.wia' \) -print0
  )
fi

test_rom=${rom_root}/n64/m64p_test_rom.v64
if [[ -f ${test_rom} ]]; then
  mv -- "${test_rom}" "${test_directory}/"
fi

move_if_present \
  "${n64_directory}/Banjo-Kazooie (USA) (Rev 1).z64" \
  "${n64_variants_directory}/Banjo-Kazooie (USA) (Rev 1).z64"
move_if_present \
  "${n64_directory}/Donkey Kong 64 (USA).z64" \
  "${n64_variants_directory}/Donkey Kong 64 (USA).z64"
move_retroarch_rom_if_present \
  "${n64_directory}/DK64 - Tag Anywhere.n64" \
  "${n64_tag_anywhere_directory}/Donkey Kong 64 - Tag Anywhere.n64"
move_retroarch_rom_if_present \
  "${n64_directory}/dk64r-rom-962137.z64" \
  "${n64_randomizer_directory}/Donkey Kong 64 Randomizer.z64"
move_if_present \
  "${n64_directory}/Donkey Kong 64 (Europe) (En,Fr,De,Es).z64" \
  "${n64_originals_directory}/Donkey Kong 64 (Europe) (En,Fr,De,Es).z64"
move_if_present \
  "${n64_mods_directory}/Donkey Kong 64 - Tag Anywhere.n64" \
  "${n64_tag_anywhere_directory}/Donkey Kong 64 - Tag Anywhere.n64"
move_if_present \
  "${n64_mods_directory}/Donkey Kong 64 Randomizer.z64" \
  "${n64_randomizer_directory}/Donkey Kong 64 Randomizer.z64"
move_if_present \
  "${gamecube_directory}/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 1).iso" \
  "${gamecube_multi_disc_directory}/disc-1/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 1).iso"
move_if_present \
  "${gamecube_directory}/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 2).iso" \
  "${gamecube_multi_disc_directory}/disc-2/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 2).iso"
move_if_present \
  "${gamecube_directory}/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 1).rvz" \
  "${gamecube_multi_disc_directory}/disc-1/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 1).rvz"
move_if_present \
  "${gamecube_directory}/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 2).rvz" \
  "${gamecube_multi_disc_directory}/disc-2/Metal Gear Solid - The Twin Snakes (Europe) (En,Fr,De,Es,It) (Disc 2).rvz"
move_if_present \
  "${wii_directory}/RMCEA4.wbfs" \
  "${wii_directory}/Mario Kart Wii Deluxe Green.wbfs"

install -m 0640 "${config_source}" "${srm_user_data}/userConfigurations.json"
install -m 0640 "${settings_source}" "${srm_user_data}/userSettings.json"
install -m 0640 "${melonds_options_source}" "${melonds_options_directory}/melonDS DS.opt"

library_state=$(
  {
    sha256sum "${config_source}" "${settings_source}" "${melonds_options_source}"
    find "${rom_root}" -type f -printf '%P\0%s\0%T@\0' | sort -z
  } | sha256sum | cut -d ' ' -f 1
)

if [[ -f ${library_state_file} ]] &&
  [[ $(<"${library_state_file}") == "${library_state}" ]]; then
  echo "Steam emulator library is already current"
  exit 0
fi

if pgrep -x steam >/dev/null || pgrep -x steamwebhelper >/dev/null; then
  echo "Steam must be stopped before updating its emulator library" >&2
  exit 1
fi

steam-rom-manager remove
steam-rom-manager add

state_file_candidate=${library_state_file}.new
printf '%s\n' "${library_state}" >"${state_file_candidate}"
mv -f "${state_file_candidate}" "${library_state_file}"
