#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -gt 0 ]] || {
  echo "Pass a command to run with the DVC R2 credential." >&2
  exit 2
}

exec mise //packages/object-storage:r2:managed -- \
  --scope AWS,CLOUDFLARE_R2_CREDENTIALS,dvc \
  --pass-env GH_TOKEN \
  --pass-env GITHUB_REPOSITORY \
  --pass-env GITHUB_RUN_ID \
  --pass-env GITHUB_RUN_NUMBER \
  --pass-env GITHUB_SERVER_URL \
  -- "$@"
