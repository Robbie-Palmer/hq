#!/usr/bin/env bash
set -euo pipefail

doppler_project=${VIRGIN_TV_DOPPLER_PROJECT:-virgin-tv}
doppler_config=${VIRGIN_TV_DOPPLER_CONFIG:-prd}

command -v doppler >/dev/null 2>&1 || {
  echo "doppler is required to store the Virgin TV credentials" >&2
  exit 1
}

username=
password=
cleanup() {
  unset username password
}
trap cleanup EXIT

read -r -s -p "Virgin Media username/email (hidden): " username
printf '\n'
read -r -s -p "Virgin Media password (hidden): " password
printf '\n'

for variable_name in username password; do
  if [[ -z ${!variable_name} ]]; then
    echo "${variable_name} must not be empty." >&2
    exit 1
  fi
  if [[ ${!variable_name} == *$'\n'* || ${!variable_name} == *$'\r'* ]]; then
    echo "${variable_name} must fit on one line." >&2
    exit 1
  fi
done

store_secret() {
  local secret_name=$1
  local secret_value=$2
  printf '%s' "${secret_value}" | doppler secrets set "${secret_name}" \
    --project "${doppler_project}" \
    --config "${doppler_config}" \
    --visibility masked \
    --no-interactive >/dev/null
}

store_secret VIRGIN_TV_USERNAME "${username}"
store_secret VIRGIN_TV_PASSWORD "${password}"
echo "Virgin TV credentials stored in ${doppler_project}/${doppler_config}."
