#!/usr/bin/env bash
set +x
set -euo pipefail
mode=${1:-cloud}
[[ "$mode" == cloud || "$mode" == cloud-dvc || "$mode" == deployed ]] || exit 2
REHEARSAL_ACCOUNT_ID=$(awk -F'"' '/^cloudflare_account_id /{print $2}' ../../infra/public-platform/terraform.tfvars)
export REHEARSAL_ACCOUNT_ID
exec doppler run --no-fallback --project personal-site --config dev_infra \
  --only-secrets NEON_API_KEY,NEON_ORG_ID,CLOUDFLARE_API_TOKEN -- \
  node --import tsx scripts/rehearsal/run.ts "$mode"
