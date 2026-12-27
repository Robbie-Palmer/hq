#!/usr/bin/env bash

set -euo pipefail

gaming_home=${1:?Gaming home directory is required}
configuration=${2:-all}
temporary_files=()

cleanup() {
  if (( ${#temporary_files[@]} > 0 )); then
    rm -f -- "${temporary_files[@]}"
  fi
}

trap cleanup EXIT

new_temporary_file() {
  local target_file=$1
  local variable_name=$2
  local created_file

  created_file=$(mktemp "${target_file}.tmp.XXXXXX")
  temporary_files+=("${created_file}")
  printf -v "${variable_name}" '%s' "${created_file}"
}

ensure_private_file() {
  local file=$1
  local backup=${file}.vector-l4-backup

  mkdir -p -- "$(dirname -- "${file}")"
  if [[ ! -e ${file} ]]; then
    install -m 0600 /dev/null "${file}"
  else
    if [[ ! -e ${backup} ]]; then
      install -m 0600 "${file}" "${backup}"
    fi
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
  new_temporary_file "${file}" temporary_file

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

  chmod 0600 "${temporary_file}"
  mv -f -- "${temporary_file}" "${file}"
}

set_cemu_fast_forward() {
  local file=$1
  local value=$2
  local temporary_file

  ensure_private_file "${file}"
  new_temporary_file "${file}" temporary_file

  if [[ ! -s ${file} ]]; then
    printf '%s\n' \
      '<?xml version="1.0" encoding="UTF-8"?>' \
      '<content>' \
      '  <Hotkeys>' \
      "    <ToggleFastForward>${value}</ToggleFastForward>" \
      '  </Hotkeys>' \
      '</content>' >"${temporary_file}"
  else
    if ! CEMU_SETTINGS_FILE="${file}" CEMU_FAST_FORWARD_VALUE="${value}" \
      python3 - >"${temporary_file}" <<'PYTHON'
import os
import sys
import xml.etree.ElementTree as element_tree

settings_file = os.environ["CEMU_SETTINGS_FILE"]
fast_forward_value = os.environ["CEMU_FAST_FORWARD_VALUE"]
parser = element_tree.XMLParser(
    target=element_tree.TreeBuilder(insert_comments=True, insert_pis=True)
)

try:
    tree = element_tree.parse(settings_file, parser=parser)
except element_tree.ParseError as error:
    raise SystemExit(f"Invalid Cemu settings XML: {error}") from error

root = tree.getroot()
if root.tag != "content":
    raise SystemExit(f"Unrecognized Cemu settings root element: {root.tag}")

hotkeys = root.find("Hotkeys")
if hotkeys is None:
    hotkeys = element_tree.SubElement(root, "Hotkeys")

toggle = hotkeys.find("ToggleFastForward")
if toggle is None:
    toggle = element_tree.SubElement(hotkeys, "ToggleFastForward")
toggle.text = fast_forward_value

element_tree.indent(tree, space="  ")
tree.write(sys.stdout.buffer, encoding="utf-8", xml_declaration=True)
PYTHON
    then
      echo "Refusing to modify an unrecognized Cemu settings file: ${file}" >&2
      return 1
    fi
  fi

  chmod 0600 "${temporary_file}"
  mv -f -- "${temporary_file}" "${file}"
}

configure_azahar() {
  local azahar_config=${gaming_home}/.config/azahar-emu/qt-config.ini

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
}

configure_ppsspp() {
  local ppsspp_directory=${gaming_home}/.config/ppsspp/PSP/SYSTEM
  local ppsspp_config=${ppsspp_directory}/ppsspp.ini
  local ppsspp_lock=${ppsspp_directory}/.vector-config.lock
  local ppsspp_lock_fd

  mkdir -p -- "${ppsspp_directory}"
  exec {ppsspp_lock_fd}>"${ppsspp_lock}"
  flock -x "${ppsspp_lock_fd}"
  set_ini_value "${ppsspp_config}" Graphics FrameRate 120
  flock -u "${ppsspp_lock_fd}"
  exec {ppsspp_lock_fd}>&-
}

configure_cemu() {
  local cemu_config=${gaming_home}/.config/Cemu/settings.xml

  set_cemu_fast_forward "${cemu_config}" '16733 -1'
}

if [[ ${configuration} == all ]]; then
  failure=0
  for configuration in cemu azahar ppsspp; do
    if ! "${BASH}" "${BASH_SOURCE[0]}" "${gaming_home}" "${configuration}"; then
      echo "Failed to configure ${configuration} fast-forward; continuing." >&2
      failure=1
    fi
  done
  exit "${failure}"
fi

case ${configuration} in
  azahar) configure_azahar ;;
  ppsspp) configure_ppsspp ;;
  cemu) configure_cemu ;;
  *)
    echo "Unknown emulator configuration: ${configuration}" >&2
    exit 64
    ;;
esac
