#!/usr/bin/env bash

set -euo pipefail

gaming_home=${1:?Gaming home directory is required}

new_temporary_file() {
  local temporary_file

  temporary_file=$(mktemp)
  printf '%s' "${temporary_file}"
}

ensure_private_file() {
  local file=$1

  mkdir -p -- "$(dirname -- "${file}")"
  if [[ ! -e ${file} ]]; then
    install -m 0600 /dev/null "${file}"
  else
    chmod 0600 "${file}"
  fi
}

set_ini_value() {
  local file=$1
  local section=$2
  local key=$3
  local value=$4
  local temporary_file
  local line
  local line_key
  local in_section=false
  local found_section=false
  local wrote_key=false

  ensure_private_file "${file}"
  temporary_file=$(new_temporary_file)

  while IFS= read -r line || [[ -n ${line} ]]; do
    if [[ ${line} =~ ^\[(.*)\][[:space:]]*$ ]]; then
      if [[ ${in_section} == true && ${wrote_key} == false ]]; then
        printf '%s=%s\n' "${key}" "${value}" >>"${temporary_file}"
        wrote_key=true
      fi

      if [[ ${BASH_REMATCH[1]} == "${section}" ]]; then
        in_section=true
        found_section=true
      else
        in_section=false
      fi

      printf '%s\n' "${line}" >>"${temporary_file}"
      continue
    fi

    line_key=${line%%=*}
    line_key=${line_key#"${line_key%%[![:space:]]*}"}
    line_key=${line_key%"${line_key##*[![:space:]]}"}

    if [[ ${in_section} == true && ${line} == *=* && ${line_key} == "${key}" ]]; then
      printf '%s=%s\n' "${key}" "${value}" >>"${temporary_file}"
      wrote_key=true
    else
      printf '%s\n' "${line}" >>"${temporary_file}"
    fi
  done <"${file}"

  if [[ ${found_section} == false ]]; then
    if [[ -s ${temporary_file} ]]; then
      printf '\n' >>"${temporary_file}"
    fi
    printf '[%s]\n%s=%s\n' "${section}" "${key}" "${value}" >>"${temporary_file}"
  elif [[ ${wrote_key} == false ]]; then
    printf '%s=%s\n' "${key}" "${value}" >>"${temporary_file}"
  fi

  install -m 0600 "${temporary_file}" "${file}"
  rm -f -- "${temporary_file}"
}

set_cemu_fast_forward() {
  local file=$1
  local value=$2
  local temporary_file
  local line
  local wrote_value=false

  ensure_private_file "${file}"
  temporary_file=$(new_temporary_file)

  if [[ ! -s ${file} ]]; then
    printf '%s\n' \
      '<?xml version="1.0" encoding="UTF-8"?>' \
      '<content>' \
      '  <Hotkeys>' \
      "    <ToggleFastForward>${value}</ToggleFastForward>" \
      '  </Hotkeys>' \
      '</content>' >"${temporary_file}"
    wrote_value=true
  elif grep -q '<ToggleFastForward>' "${file}"; then
    while IFS= read -r line || [[ -n ${line} ]]; do
      if [[ ${line} == *'<ToggleFastForward>'* ]]; then
        printf '    <ToggleFastForward>%s</ToggleFastForward>\n' "${value}" >>"${temporary_file}"
        wrote_value=true
      else
        printf '%s\n' "${line}" >>"${temporary_file}"
      fi
    done <"${file}"
  elif grep -q '<Hotkeys>' "${file}"; then
    while IFS= read -r line || [[ -n ${line} ]]; do
      printf '%s\n' "${line}" >>"${temporary_file}"
      if [[ ${line} == *'<Hotkeys>'* ]]; then
        printf '    <ToggleFastForward>%s</ToggleFastForward>\n' "${value}" >>"${temporary_file}"
        wrote_value=true
      fi
    done <"${file}"
  elif grep -q '</content>' "${file}"; then
    while IFS= read -r line || [[ -n ${line} ]]; do
      if [[ ${line} == *'</content>'* ]]; then
        printf '  <Hotkeys>\n    <ToggleFastForward>%s</ToggleFastForward>\n  </Hotkeys>\n' \
          "${value}" >>"${temporary_file}"
        wrote_value=true
      fi
      printf '%s\n' "${line}" >>"${temporary_file}"
    done <"${file}"
  fi

  if [[ ${wrote_value} == false ]]; then
    rm -f -- "${temporary_file}"
    echo "Refusing to modify an unrecognized Cemu settings file: ${file}" >&2
    return 1
  fi

  install -m 0600 "${temporary_file}" "${file}"
  rm -f -- "${temporary_file}"
}

azahar_config=${gaming_home}/.config/azahar-emu/qt-config.ini
set_ini_value "${azahar_config}" Renderer turbo_limit 200
set_ini_value "${azahar_config}" Renderer 'turbo_limit\default' false
set_ini_value "${azahar_config}" UI \
  'Shortcuts\Main%20Window\Toggle%20Per-Application%20Speed\KeySeq' ''
set_ini_value "${azahar_config}" UI \
  'Shortcuts\Main%20Window\Toggle%20Per-Application%20Speed\KeySeq\default' false
set_ini_value "${azahar_config}" UI \
  'Shortcuts\Main%20Window\Toggle%20Turbo%20Mode\KeySeq' Ctrl+F10
set_ini_value "${azahar_config}" UI \
  'Shortcuts\Main%20Window\Toggle%20Turbo%20Mode\KeySeq\default' false

ppsspp_config=${gaming_home}/.config/ppsspp/PSP/SYSTEM/ppsspp.ini
ppsspp_controls=${gaming_home}/.config/ppsspp/PSP/SYSTEM/controls.ini
set_ini_value "${ppsspp_config}" Graphics FrameRate 120
set_ini_value "${ppsspp_controls}" ControlMapping SpeedToggle 1-140

cemu_config=${gaming_home}/.config/Cemu/settings.xml
set_cemu_fast_forward "${cemu_config}" '16733 -1'
