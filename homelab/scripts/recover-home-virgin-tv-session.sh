#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
item_uri=${VIRGIN_TV_PASS_URI:-pass://Personal/Virgin Media}

if [[ ${1:-} != --resolved ]]; then
  command -v pass-cli >/dev/null 2>&1 || {
    echo "pass-cli is required to recover the Virgin TV session" >&2
    exit 1
  }
  pass-cli info >/dev/null

  export VIRGIN_TV_USERNAME="${item_uri}/username"
  export VIRGIN_TV_PASSWORD="${item_uri}/password"
  if [[ -n ${VIRGIN_TV_PASS_TOTP_URI:-} ]]; then
    export VIRGIN_TV_TOTP=${VIRGIN_TV_PASS_TOTP_URI}
  fi

  exec pass-cli run -- bash "${BASH_SOURCE[0]}" --resolved
fi

for variable_name in VIRGIN_TV_USERNAME VIRGIN_TV_PASSWORD; do
  if [[ -z ${!variable_name:-} || ${!variable_name} == pass://* ]]; then
    echo "Proton Pass did not resolve ${variable_name}." >&2
    exit 1
  fi
  if [[ ${!variable_name} == *$'\n'* || ${!variable_name} == *$'\r'* ]]; then
    echo "${variable_name} must fit on one line." >&2
    exit 1
  fi
done

if [[ -n ${VIRGIN_TV_TOTP:-} ]]; then
  if [[ ${VIRGIN_TV_TOTP} == pass://* ]]; then
    echo "Proton Pass did not resolve VIRGIN_TV_TOTP." >&2
    exit 1
  fi
  if [[ ! ${VIRGIN_TV_TOTP} =~ ^[0-9]{6,8}$ ]]; then
    echo "VIRGIN_TV_TOTP must be a six-to-eight digit code." >&2
    exit 1
  fi
fi

exec uv run --no-build --script \
  "${script_dir}/recover_virgin_tv_session.py" recover
