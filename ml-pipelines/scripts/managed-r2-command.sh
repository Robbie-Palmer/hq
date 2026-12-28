#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -gt 0 ]] || {
  echo "Pass a command to run with the DVC R2 credential." >&2
  exit 2
}

managed_arguments=(--scope AWS,CLOUDFLARE_R2_CREDENTIALS,dvc)
passed_environment=(
  GH_TOKEN
  GITHUB_REPOSITORY
  GITHUB_RUN_ID
  GITHUB_RUN_NUMBER
  GITHUB_SERVER_URL
  OPENROUTER_API_KEY
)

for name in "${passed_environment[@]}"; do
  if [[ -n "${!name:-}" ]]; then
    managed_arguments+=(--pass-env "$name")
  fi
done

exec mise //packages/object-storage:r2:managed -- \
  "${managed_arguments[@]}" \
  -- "$@"
