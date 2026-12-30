#!/usr/bin/env bash

set -euo pipefail

umask 077

if [[ ${EUID} -eq 0 ]]; then
  echo "Run this command as the gaming user." >&2
  exit 1
fi

IFS= read -r ra_username
IFS= read -r ra_token

if [[ -z ${ra_username} || -z ${ra_token} ]]; then
  echo "Expected the RetroAchievements username and login token on separate input lines." >&2
  exit 1
fi

if [[ ${ra_username} == *$'\n'* || ${ra_token} == *$'\n'* ]]; then
  echo "RetroAchievements credentials must each fit on one line." >&2
  exit 1
fi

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

  mkdir -p -- "$(dirname -- "${file}")"
  if [[ ! -e ${file} ]]; then
    install -m 0600 /dev/null "${file}"
  else
    chmod 0600 "${file}"
  fi
}

set_assignment() {
  local file=$1
  local key=$2
  local value=$3
  local temporary_file
  local line
  local replaced=false

  ensure_private_file "${file}"
  new_temporary_file "${file}" temporary_file

  while IFS= read -r line || [[ -n ${line} ]]; do
    if [[ ${line} =~ ^${key}[[:space:]]*= ]]; then
      printf '%s = "%s"\n' "${key}" "${value}" >>"${temporary_file}"
      replaced=true
    else
      printf '%s\n' "${line}" >>"${temporary_file}"
    fi
  done <"${file}"

  if [[ ${replaced} == false ]]; then
    printf '%s = "%s"\n' "${key}" "${value}" >>"${temporary_file}"
  fi

  chmod 0600 "${temporary_file}"
  mv -f -- "${temporary_file}" "${file}"
}

set_ini_value() {
  local file=$1
  local section=$2
  local key=$3
  local value=$4
  local temporary_file
  local line
  local in_section=false
  local found_section=false
  local wrote_key=false

  ensure_private_file "${file}"
  new_temporary_file "${file}" temporary_file

  while IFS= read -r line || [[ -n ${line} ]]; do
    if [[ ${line} =~ ^\[(.*)\][[:space:]]*$ ]]; then
      if [[ ${in_section} == true && ${wrote_key} == false ]]; then
        printf '%s = %s\n' "${key}" "${value}" >>"${temporary_file}"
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

    if [[ ${in_section} == true && ${line} =~ ^${key}[[:space:]]*= ]]; then
      printf '%s = %s\n' "${key}" "${value}" >>"${temporary_file}"
      wrote_key=true
    else
      printf '%s\n' "${line}" >>"${temporary_file}"
    fi
  done <"${file}"

  if [[ ${found_section} == false ]]; then
    if [[ -s ${temporary_file} ]]; then
      printf '\n' >>"${temporary_file}"
    fi
    printf '[%s]\n%s = %s\n' "${section}" "${key}" "${value}" >>"${temporary_file}"
  elif [[ ${wrote_key} == false ]]; then
    printf '%s = %s\n' "${key}" "${value}" >>"${temporary_file}"
  fi

  chmod 0600 "${temporary_file}"
  mv -f -- "${temporary_file}" "${file}"
}

retroarch_config="${HOME}/.config/retroarch/retroarch.cfg"
set_assignment "${retroarch_config}" cheevos_enable true
set_assignment "${retroarch_config}" cheevos_username "${ra_username}"
set_assignment "${retroarch_config}" cheevos_token "${ra_token}"
set_assignment "${retroarch_config}" cheevos_password ""
set_assignment "${retroarch_config}" cheevos_hardcore_mode_enable false
set_assignment "${retroarch_config}" cheevos_badges_enable true
set_assignment "${retroarch_config}" cheevos_leaderboards_enable true
set_assignment "${retroarch_config}" cheevos_richpresence_enable true
set_assignment "${retroarch_config}" cheevos_verbose_enable true

dolphin_config="${HOME}/.config/dolphin-emu/RetroAchievements.ini"
dolphin_main_config="${HOME}/.config/dolphin-emu/Dolphin.ini"
set_ini_value "${dolphin_config}" Achievements Enabled True
set_ini_value "${dolphin_config}" Achievements Username "${ra_username}"
set_ini_value "${dolphin_config}" Achievements ApiToken "${ra_token}"
set_ini_value "${dolphin_config}" Achievements HardcoreEnabled False
set_ini_value "${dolphin_config}" Achievements LeaderboardTrackerEnabled True
set_ini_value "${dolphin_config}" Achievements ChallengeIndicatorsEnabled True
set_ini_value "${dolphin_config}" Achievements ProgressEnabled True
set_ini_value "${dolphin_main_config}" Core CPUThread False

ppsspp_config="${HOME}/.config/ppsspp/PSP/SYSTEM/ppsspp.ini"
ppsspp_token_file="${HOME}/.config/ppsspp/PSP/SYSTEM/ppsspp_retroachievements.dat"
ppsspp_lock="${HOME}/.config/ppsspp/PSP/SYSTEM/.vector-config.lock"
mkdir -p -- "$(dirname -- "${ppsspp_lock}")"
exec {ppsspp_lock_fd}>"${ppsspp_lock}"
flock -x "${ppsspp_lock_fd}"
set_ini_value "${ppsspp_config}" Achievements AchievementsEnable True
set_ini_value "${ppsspp_config}" Achievements AchievementsChallengeMode False
set_ini_value "${ppsspp_config}" Achievements AchievementsUserName "${ra_username}"
set_ini_value "${ppsspp_config}" Achievements AchievementsSoundEffects True
ensure_private_file "${ppsspp_token_file}"
printf '%s' "${ra_token}" >"${ppsspp_token_file}"
flock -u "${ppsspp_lock_fd}"
exec {ppsspp_lock_fd}>&-

echo "Configured RetroAchievements for RetroArch, Dolphin, and PPSSPP."
