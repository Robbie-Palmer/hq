#!/usr/bin/env bash
set +x
set -euo pipefail
INBOX_ACCOUNT=$(awk -F'"' '/^cloudflare_account_id /{print $2}' ../../infra/public-platform/terraform.tfvars)
export INBOX_ACCOUNT
secrets=NEON_API_KEY,NEON_ORG_ID,CLOUDFLARE_API_TOKEN
if [[ "$1" == diagnostics ]]; then secrets=CLOUDFLARE_API_TOKEN; fi
exec doppler run --no-fallback --project personal-site --config dev_infra \
  --only-secrets "$secrets" -- \
  node --import tsx scripts/production/controls.ts "$@"
