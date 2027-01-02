#!/usr/bin/env bash
set +x
set -euo pipefail
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
export WRANGLER_WRITE_LOGS=false
CLOUDFLARE_ACCOUNT_ID=$(awk -F'"' '/^cloudflare_account_id /{print $2}' ../../infra/public-platform/terraform.tfvars)
[[ "$CLOUDFLARE_ACCOUNT_ID" =~ ^[a-f0-9]{32}$ ]] || exit 1
export CLOUDFLARE_ACCOUNT_ID
exec doppler run --no-fallback --project personal-site --config ops_inbox_signal_deploy \
  --only-secrets CLOUDFLARE_API_TOKEN -- \
  node_modules/.bin/wrangler deploy --config scripts/production/wrangler.jsonc --no-autoconfig
