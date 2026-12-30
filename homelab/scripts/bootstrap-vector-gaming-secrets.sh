#!/usr/bin/env bash
set -euo pipefail

project=gaming
config=prd

for command in doppler jq openssl; do
  command -v "${command}" >/dev/null 2>&1 || {
    echo "${command} is required" >&2
    exit 1
  }
done

if ! doppler configs --project "${project}" --json \
  | jq --exit-status --arg config "${config}" 'any(.[]; .name == $config)' >/dev/null; then
  echo "required Doppler config ${project}/${config} does not exist" >&2
  exit 1
fi

secret_names=$(doppler secrets \
  --project "${project}" \
  --config "${config}" \
  --only-names \
  --json)

ensure_generated_secret() {
  local name=$1
  if jq --exit-status --arg name "${name}" 'has($name)' <<<"${secret_names}" >/dev/null; then
    return
  fi

  openssl rand -hex 32 \
    | doppler secrets set "${name}" \
        --project "${project}" \
        --config "${config}" \
        --visibility masked \
        --no-interactive \
        --silent >/dev/null
}

ensure_generated_secret ROMM_AUTH_SECRET_KEY
ensure_generated_secret ROMM_DB_PASSWORD
ensure_generated_secret ROMM_DB_ROOT_PASSWORD

echo "Doppler config ${project}/${config} has the required RomM secrets"
