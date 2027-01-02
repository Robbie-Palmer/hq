#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
unset TF_LOG TF_LOG_PATH TF_WORKSPACE TF_CLI_ARGS TF_DATA_DIR
case "$1" in
  lint)
    terraform fmt -check
    TF_DATA_DIR=$(mktemp -d)
    export TF_DATA_DIR
    trap 'rm -rf "$TF_DATA_DIR"' EXIT
    terraform init -backend=false -input=false >/dev/null
    terraform validate
    ;;
  init)
    exec doppler run --no-fallback --project personal-site --config dev_infra \
      --only-secrets TF_API_TOKEN -- bash -c 'export TF_TOKEN_app_terraform_io=$TF_API_TOKEN; exec terraform init -input=false -no-color'
    ;;
  plan|adopt)
    exec doppler run --no-fallback --project personal-site --config dev_infra \
      --only-secrets TF_API_TOKEN,NEON_ORG_ID,NEON_API_KEY,CLOUDFLARE_API_TOKEN -- node scripts/stores.mjs "$1"
    ;;
  *) exit 2 ;;
esac
