#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
doppler_project=${VIRGIN_TV_DOPPLER_PROJECT:-virgin-tv}
doppler_config=${VIRGIN_TV_DOPPLER_CONFIG:-prd}

if [[ ${1:-} != --resolved ]]; then
  command -v doppler >/dev/null 2>&1 || {
    echo "doppler is required to recover the Virgin TV session" >&2
    exit 1
  }
  unset VIRGIN_TV_USERNAME VIRGIN_TV_PASSWORD VIRGIN_TV_TOTP
  exec doppler run \
    --project "${doppler_project}" \
    --config "${doppler_config}" \
    --no-fallback \
    --only-secrets VIRGIN_TV_USERNAME \
    --only-secrets VIRGIN_TV_PASSWORD \
    -- bash "${BASH_SOURCE[0]}" --resolved
fi

for variable_name in VIRGIN_TV_USERNAME VIRGIN_TV_PASSWORD; do
  if [[ -z ${!variable_name:-} ]]; then
    echo "Doppler did not provide ${variable_name}." >&2
    exit 1
  fi
  if [[ ${!variable_name} == *$'\n'* || ${!variable_name} == *$'\r'* ]]; then
    echo "${variable_name} must fit on one line." >&2
    exit 1
  fi
done

exec uv run --no-build --script \
  "${script_dir}/recover_virgin_tv_session.py" recover
