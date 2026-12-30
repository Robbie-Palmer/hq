#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$project_root/versions.env"

required=(R2_ENDPOINT R2_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN)
for variable in "${required[@]}"; do
  [[ -n "${!variable:-}" ]] || {
    echo "$variable is required for the existing-bucket check" >&2
    exit 2
  }
done

docker run --rm \
  --env AWS_ACCESS_KEY_ID \
  --env AWS_SECRET_ACCESS_KEY \
  --env AWS_SESSION_TOKEN \
  --env AWS_DEFAULT_REGION=auto \
  --env AWS_EC2_METADATA_DISABLED=true \
  --entrypoint aws \
  "$AWS_CLI_IMAGE" \
  --endpoint-url "$R2_ENDPOINT" --region auto \
  s3api head-bucket --bucket "$R2_BUCKET"
