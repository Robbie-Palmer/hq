#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
provider="$script_dir/provider-operation.sh"
bootstrap="$script_dir/check-bootstrap.sh"
token_handoff="$script_dir/install-service-tokens.sh"
contract="$script_dir/../operations/bootstrap-contract.json"
operations_driver="$script_dir/../operations/operate.sh"
repository_root="$(cd "$script_dir/../../.." && pwd)"
temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/personal-finance-operation-test.XXXXXX")"
export PERSONAL_FINANCE_RUNTIME_ROOT="$temp_dir/runtime"
preview_context="$PERSONAL_FINANCE_RUNTIME_ROOT/pr-42.json"
trap 'rm -rf -- "$temp_dir"' EXIT

fail() {
  echo "provider-operation.test.sh: $*" >&2
  exit 1
}

assert_fails() {
  if "$@" >"$temp_dir/stdout" 2>"$temp_dir/stderr"; then
    fail "expected command to fail: $*"
  fi
}

assert_succeeds() {
  if ! "$@" >"$temp_dir/stdout" 2>"$temp_dir/stderr"; then
    cat "$temp_dir/stderr" >&2
    fail "expected command to pass: $*"
  fi
}

assert_succeeds bash "$bootstrap" contract
jq -e 'has("values") | not' "$contract" >/dev/null
jq -e 'all(.configs[]; has("required") and (has("secrets") | not))' "$contract" >/dev/null

check_only_bin="$temp_dir/check-only-bin"
mkdir "$check_only_bin"
for command_name in bash dirname find jq mktemp rmdir unlink; do
  ln -s "$(command -v "$command_name")" "$check_only_bin/$command_name"
done
assert_succeeds env PATH="$check_only_bin" PERSONAL_FINANCE_TOKEN_HANDOFF_CHECK_ONLY=1 \
  bash "$token_handoff"
[[ "$(grep -c '^Would install a scoped token' "$temp_dir/stdout")" == "6" ]] \
  || fail "service-token handoff did not cover all six configs"

# Stop before Terraform runs and verify the plan cannot use the apply environment.
plan_driver=(env -u TERRAFORM_PLAN_AGE_RECIPIENT OPERATIONS_SECRET_CONFIG_REF=doppler://personal-finance/ops)
assert_fails "${plan_driver[@]}" OPERATIONS_GITHUB_ENVIRONMENT=production-personal-finance-plan bash "$operations_driver" production-plan
grep -Fq "Missing required environment variable: TERRAFORM_PLAN_AGE_RECIPIENT" "$temp_dir/stderr"
assert_fails "${plan_driver[@]}" OPERATIONS_GITHUB_ENVIRONMENT=production-personal-finance bash "$operations_driver" production-plan
grep -Fq "Expected GitHub environment 'production-personal-finance-plan'" "$temp_dir/stderr"

workflow_root="$repository_root/.github/workflows"
grep -Fq "production-personal-finance-plan" "$workflow_root/personal-finance-operations-production.yml"
grep -Fq 'secrets.PROJECT_PRODUCTION_PLAN_DOPPLER_TOKEN' "$workflow_root/personal-finance-operations-production.yml"
grep -Fq 'secrets.PROJECT_PRODUCTION_APPLY_DOPPLER_TOKEN' "$workflow_root/personal-finance-operations-production.yml"
grep -Fq 'secrets.PROJECT_PREVIEW_DOPPLER_TOKEN' "$workflow_root/personal-finance-operations-preview.yml"
grep -Fq 'secrets.PROJECT_BACKUP_DOPPLER_TOKEN' "$workflow_root/personal-finance-operations-backup.yml"
grep -Fq 'secrets.PROJECT_ALERT_DOPPLER_TOKEN' "$workflow_root/personal-finance-operations-alert.yml"
grep -Fq "PERSONAL_FINANCE_OPERATIONS_READY" "$workflow_root/personal-finance-operations-preview.yml"
if grep -Fq "action: restore" "$workflow_root/personal-finance-operations-backup.yml"; then
  fail "scheduled backup workflow must not receive restore-key custody"
fi
for workflow in personal-finance-infra-ci.yml personal-finance-infra.yml personal-finance-drift.yml; do
  # shellcheck disable=SC2016 # Match the literal GitHub Actions expression.
  grep -Fq 'DOPPLER_TOKEN: ${{ secrets.DOPPLER_TOKEN }}' "$workflow_root/$workflow"
done

assert_fails env OPERATIONS_SECRET_CONFIG_REF=doppler://personal-finance/ops \
  TERRAFORM_PLAN_AGE_RECIPIENT=sentinel-secret bash "$bootstrap" runtime
grep -Fq "TF_API_TOKEN" "$temp_dir/stderr"
if grep -Fq "sentinel-secret" "$temp_dir/stdout" "$temp_dir/stderr"; then
  fail "bootstrap check printed a supplied value"
fi

mapfile -t plan_names < <(jq -r '.configs[] | select(.reference == "doppler://personal-finance/ops") | .required[]' "$contract")
plan_environment=(OPERATIONS_SECRET_CONFIG_REF=doppler://personal-finance/ops)
for name in "${plan_names[@]}"; do
  plan_environment+=("$name=sentinel-secret")
done
assert_succeeds env "${plan_environment[@]}" bash "$bootstrap" runtime
if grep -Fq "sentinel-secret" "$temp_dir/stdout" "$temp_dir/stderr"; then
  fail "successful bootstrap check printed a supplied value"
fi

assert_succeeds env -u R2_ACCESS_KEY_ID -u R2_SECRET_ACCESS_KEY -u CLOUDFLARE_R2_CREDENTIALS \
  OPERATIONS_SECRET_CONFIG_REF=doppler://personal-finance/backup \
  AGE_RECIPIENT=sentinel-recipient CLOUDFLARE_ACCOUNT_ID=sentinel-id \
  NEON_DATABASE_URL_UNPOOLED=sentinel-secret R2_DATABASE_BACKUPS_BUCKET_NAME=example-backups \
  bash "$bootstrap" runtime

common_preview=(
  PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1
  PR_NUMBER=42
  BETTER_AUTH_SECRET=sentinel-secret
  CANARY_PREVIEW_AUTH_TOKEN=sentinel-secret
  CF_ACCESS_CLIENT_ID=sentinel-secret
  CF_ACCESS_CLIENT_SECRET=sentinel-secret
  CF_ACCESS_SERVICE_TOKEN_ID=sentinel-id
  CF_PAGES_HOST=personal-site.example.test
  CLOUDFLARE_ACCOUNT_ID=sentinel-id
  CLOUDFLARE_API_TOKEN=sentinel-secret
  CLOUDFLARE_WORKERS_SUBDOMAIN=example
  NEON_API_KEY=sentinel-secret
  PERSONAL_FINANCE_DATABASE_NAME=personal_finance
  PERSONAL_FINANCE_DATABASE_ROLE=personal_finance_owner
  PERSONAL_FINANCE_PREVIEW_NEON_PROJECT_ID=sentinel-id
  POSTHOG_HOST=https://example.invalid
  POSTHOG_PERSONAL_API_KEY=sentinel-secret
  POSTHOG_PROJECT_ID=1
  POSTHOG_WRITE_KEY=sentinel-secret
)

for operation in preview-provision preview-migrate preview-seed preview-deploy preview-smoke preview-telemetry preview-cleanup; do
  assert_succeeds env "${common_preview[@]}" bash "$provider" "$operation"
  if grep -Fq "sentinel-secret" "$temp_dir/stdout" "$temp_dir/stderr"; then
    fail "$operation printed a supplied value"
  fi
done

assert_fails env "${common_preview[@]}" PR_NUMBER=0 bash "$provider" preview-provision
grep -Fq "positive integer" "$temp_dir/stderr"

grep -Fq 'run_step "terraform-init" run_terraform plan terraform' "$operations_driver" \
  || fail "production plan must map the scoped Terraform environment"
grep -Fq 'run_step "terraform-init" run_terraform apply terraform' "$operations_driver" \
  || fail "production apply must map the scoped Terraform environment"
grep -Fq 'mise x age@1.3.2 -- age --decrypt' "$provider" \
  || fail "restore must use the pinned age binary"

fake_api_bin="$temp_dir/fake-api-bin"
fake_branch_request="$temp_dir/branch-request.json"
mkdir "$fake_api_bin"
cat >"$fake_api_bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

output=""
request="GET"
url=""
data_binary=""
while (($# > 0)); do
  case "$1" in
    --output)
      output="$2"
      shift 2
      ;;
    --request)
      request="$2"
      shift 2
      ;;
    --url)
      url="$2"
      shift 2
      ;;
    --data-binary)
      data_binary="$2"
      shift 2
      ;;
    --config | --connect-timeout | --max-time | --header | --data-urlencode)
      shift 2
      ;;
    --disable | --fail | --silent | --show-error | --get)
      shift
      ;;
    *)
      echo "Unexpected fake curl argument: $1" >&2
      exit 2
      ;;
  esac
done

[[ -n "$output" && -n "$url" ]]
if [[ "$request" == "GET" && "$url" == */branches ]]; then
  printf '%s\n' '{"branches":[]}' >"$output"
elif [[ "$request" == "POST" && "$url" == */branches ]]; then
  cp "${data_binary#@}" "$FAKE_BRANCH_REQUEST"
  dirname "$output" >"$FAKE_BRANCH_REQUEST.work-dir"
  printf '%s\n' '{"branch":{"id":"br-preview"}}' >"$output"
elif [[ "$request" == "GET" && "$url" == */connection_uri ]]; then
  printf '%s\n' '{"uri":"postgresql://preview.invalid/database"}' >"$output"
elif [[ "$request" == "GET" && "$url" == */access/apps ]]; then
  printf '%s\n' '{"success":true,"result":[]}' >"$output"
elif [[ "$request" == "POST" && "$url" == */access/apps ]]; then
  printf '%s\n' '{"success":true,"result":{"id":"app-preview","aud":"aud-preview"}}' >"$output"
elif [[ "$request" == "GET" && "$url" == */access/apps/app-preview/policies ]]; then
  printf '%s\n' '{"success":true,"result":[]}' >"$output"
elif [[ "$request" == "POST" && "$url" == */access/apps/app-preview/policies ]]; then
  printf '%s\n' '{"success":true,"result":{"id":"policy-preview"}}' >"$output"
else
  echo "Unexpected fake curl request: $request $url" >&2
  exit 2
fi
EOF
chmod 700 "$fake_api_bin/curl"
cat >"$fake_api_bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

env_file=""
for argument in "$@"; do
  [[ "$argument" != *"postgresql://"* ]] || {
    echo "Database URL leaked into Docker arguments" >&2
    exit 2
  }
done
while (($# > 0)); do
  case "$1" in
    --env-file)
      env_file="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
[[ -n "$env_file" && -f "$env_file" ]]
grep -Fqx 'DATABASE_URL=postgresql://preview.invalid/database' "$env_file"
printf '%s\n' invoked >"$FAKE_DOCKER_LOG"
EOF
chmod 700 "$fake_api_bin/docker"

assert_succeeds env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_BRANCH_REQUEST="$fake_branch_request" \
  bash "$provider" preview-provision
jq -e '
  .branch.name == "pr-42"
  and .endpoints == [{"type": "read_write"}]
' "$fake_branch_request" >/dev/null
[[ ! -e "$(cat "$fake_branch_request.work-dir")" ]] || fail "private operation files survived provisioning"
[[ -f "$preview_context" ]] || fail "preview provision did not write its runtime context"
fake_docker_log="$temp_dir/docker.log"
assert_succeeds env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_DOCKER_LOG="$fake_docker_log" \
  bash "$provider" preview-seed
grep -Fqx invoked "$fake_docker_log"
cat >"$fake_api_bin/mise" <<'EOF'
#!/usr/bin/env bash
echo "sensitive-fixture $DATABASE_URL"
echo "sensitive-fixture SQL details" >&2
exit 1
EOF
chmod 700 "$fake_api_bin/mise"
assert_fails env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" bash "$provider" preview-migrate
grep -Fq '"event":"personal_finance_migration_failed"' "$temp_dir/stderr"
grep -Fq '"deployment":"preview"' "$temp_dir/stderr"
if grep -Eq 'postgresql://|sensitive-fixture' "$temp_dir/stdout" "$temp_dir/stderr"; then
  fail "preview migration diagnostics leaked"
fi

fake_health_attempts="$temp_dir/health-attempts"
fake_sleep_log="$temp_dir/sleep.log"
cat >"$fake_api_bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

output=""
request="GET"
url=""
write_out=""
while (($# > 0)); do
  case "$1" in
    --output)
      output="$2"
      shift 2
      ;;
    --request)
      request="$2"
      shift 2
      ;;
    --url)
      url="$2"
      shift 2
      ;;
    --write-out)
      write_out="$2"
      shift 2
      ;;
    --data-binary)
      data_binary="$2"
      shift 2
      ;;
    --connect-timeout | --max-time | --header | --data | --config)
      shift 2
      ;;
    --disable | --fail | --silent | --show-error)
      shift
      ;;
    *)
      echo "Unexpected fake curl argument: $1" >&2
      exit 2
      ;;
  esac
done

[[ -n "$output" && -n "$url" ]]
case "$url" in
  */health)
    [[ "$write_out" == '%{http_code}' ]]
    attempts="$(cat "$FAKE_HEALTH_ATTEMPTS" 2>/dev/null || printf '0')"
    attempts="$((attempts + 1))"
    printf '%s\n' "$attempts" >"$FAKE_HEALTH_ATTEMPTS"
    status="$(printf '%s\n' "$FAKE_HEALTH_RESPONSES" | cut -d, -f"$attempts")"
    if [[ -z "$status" ]]; then
      status="${FAKE_HEALTH_RESPONSES##*,}"
    fi
    if [[ "$status" == "transport-error" ]]; then
      exit 28
    fi
    if [[ "$status" == "200" ]]; then
      printf '%s\n' "${FAKE_HEALTH_BODY:-{\"status\":\"ok\"}}" >"$output"
    else
      printf '%s\n' '{"status":"starting"}' >"$output"
    fi
    printf '%s' "$status"
    ;;
  */api/canary/household)
    [[ "$request" == "GET" || "$request" == "PUT" ]]
    printf '%s\n' '{"id":"synthetic-household-preview-canary","classification":"synthetic-only","label":"synthetic household"}' >"$output"
    ;;
  */api/v1/households)
    [[ "$write_out" == '%{http_code}' ]]
    printf '%s\n' '{}' >"$output"
    printf '401'
    ;;
  */capture/)
    [[ "$request" == "POST" ]]
    printf '%s\n' '{}' >"$output"
    ;;
  */api/projects/1/query/)
    [[ "$request" == "POST" ]]
    jq -e --arg id "$FAKE_CORRELATION" '
      .refresh == "force_blocking" and .query.kind == "HogQLQuery"
      and (.query.query | contains("personal_finance_preview_canary")
        and contains("synthetic-only") and contains($id))
    ' "${data_binary#@}" >/dev/null
    if [[ ! -s "$FAKE_SLEEP_LOG" || ${FAKE_MISSING:-0} == 1 ]]; then
      printf '%s\n' '{"results":[[0]]}' >"$output"
    else
      printf '%s\n' '{"results":[[1]]}' >"$output"
    fi
    ;;
  *)
    echo "Unexpected fake curl request: $request $url" >&2
    exit 2
    ;;
esac
EOF
chmod 700 "$fake_api_bin/curl"
cat >"$fake_api_bin/sleep" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == "5" ]]
printf '%s\n' "$1" >>"$FAKE_SLEEP_LOG"
EOF
chmod 700 "$fake_api_bin/sleep"

printf '0\n' >"$fake_health_attempts"
: >"$fake_sleep_log"
assert_fails env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_HEALTH_ATTEMPTS="$fake_health_attempts" \
  FAKE_HEALTH_RESPONSES=transport-error FAKE_SLEEP_LOG="$fake_sleep_log" \
  bash "$provider" preview-smoke
grep -Fq 'preview health request failed' "$temp_dir/stderr"
grep -Fqx 1 "$fake_health_attempts"
[[ ! -s "$fake_sleep_log" ]] || fail "preview smoke retried a transport error"

printf '0\n' >"$fake_health_attempts"
: >"$fake_sleep_log"
assert_fails env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_HEALTH_ATTEMPTS="$fake_health_attempts" \
  FAKE_HEALTH_RESPONSES=503 FAKE_SLEEP_LOG="$fake_sleep_log" \
  bash "$provider" preview-smoke
grep -Fq 'preview health returned HTTP 503' "$temp_dir/stderr"
grep -Fqx 1 "$fake_health_attempts"
[[ ! -s "$fake_sleep_log" ]] || fail "preview smoke retried a non-404 response"

printf '0\n' >"$fake_health_attempts"
: >"$fake_sleep_log"
assert_fails env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_HEALTH_ATTEMPTS="$fake_health_attempts" \
  FAKE_HEALTH_RESPONSES=200 FAKE_HEALTH_BODY='{"status":"starting"}' \
  FAKE_SLEEP_LOG="$fake_sleep_log" bash "$provider" preview-smoke
grep -Fq 'preview health response was invalid' "$temp_dir/stderr"
grep -Fqx 1 "$fake_health_attempts"
[[ ! -s "$fake_sleep_log" ]] || fail "preview smoke retried an invalid health body"

printf '0\n' >"$fake_health_attempts"
: >"$fake_sleep_log"
assert_fails env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_HEALTH_ATTEMPTS="$fake_health_attempts" \
  FAKE_HEALTH_RESPONSES=404 FAKE_SLEEP_LOG="$fake_sleep_log" \
  bash "$provider" preview-smoke
grep -Fq 'preview route did not become ready' "$temp_dir/stderr"
grep -Fqx 6 "$fake_health_attempts"
[[ "$(wc -l <"$fake_sleep_log")" == "5" ]] || fail "preview smoke exceeded its retry delay bound"

printf '0\n' >"$fake_health_attempts"
: >"$fake_sleep_log"
assert_succeeds env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  PATH="$fake_api_bin:$PATH" FAKE_HEALTH_ATTEMPTS="$fake_health_attempts" \
  FAKE_HEALTH_RESPONSES=404,404,200 FAKE_SLEEP_LOG="$fake_sleep_log" \
  bash "$provider" preview-smoke
grep -Fqx 3 "$fake_health_attempts"
[[ "$(wc -l <"$fake_sleep_log")" == "2" ]] || fail "preview smoke used an unexpected retry delay count"

telemetry_env=("${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0
  PATH="$fake_api_bin:$PATH" FAKE_SLEEP_LOG="$fake_sleep_log"
  FAKE_CORRELATION="$(git -C "$repository_root" rev-parse --short=12 HEAD)-pr-42")
: >"$fake_sleep_log"
assert_succeeds env "${telemetry_env[@]}" bash "$provider" preview-telemetry
[[ "$(wc -l <"$fake_sleep_log")" == 1 ]] || fail "telemetry must retry an initial zero count"
assert_fails env "${telemetry_env[@]}" FAKE_MISSING=1 bash "$provider" preview-telemetry
grep -Fq 'PostHog did not return the preview telemetry correlation' "$temp_dir/stderr"
printf '%s\n' '{"telemetry_correlation_id":"000000000000-pr-43"}' >"$preview_context"
assert_fails env "${telemetry_env[@]}" bash "$provider" preview-telemetry
grep -Fq 'invalid preview telemetry correlation' "$temp_dir/stderr"
unlink "$fake_api_bin/sleep"
unlink "$preview_context"

production_origin=https://example.invalid
common_production=(
  PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1
  BETTER_AUTH_SECRET=sentinel-secret
  CF_ACCESS_CLIENT_ID=sentinel-id
  CF_ACCESS_CLIENT_SECRET=sentinel-secret
  CF_ACCESS_SERVICE_TOKEN_ID=sentinel-id
  CLOUDFLARE_ACCOUNT_ID=sentinel-id
  CLOUDFLARE_API_TOKEN=sentinel-secret
  GOOGLE_CLIENT_ID=sentinel-id
  GOOGLE_CLIENT_SECRET=sentinel-secret
  PERSONAL_FINANCE_HYPERDRIVE_ID=sentinel-id
  PERSONAL_FINANCE_PRODUCTION_URL="$production_origin"
  PERSONAL_FINANCE_SITE_URL=https://site.example.invalid
  PERSONAL_FINANCE_TERRAFORM_CLOUDFLARE_ACCESS='{"allowed_emails":["owner@example.test"]}'
  PRODUCTION_DATABASE_URL=postgresql://production.invalid/database
)

for operation in production-migrate production-deploy production-smoke; do
  assert_succeeds env "${common_production[@]}" bash "$provider" "$operation"
done

# Mutate the accepted origin in check-only mode. Reject a downgrade, a
# different scheme and a URL with a path before preparing Access headers.
for invalid_origin in "${production_origin/https:/http:}" "${production_origin/https:/wss:}" "$production_origin/api"; do
  assert_fails env "${common_production[@]}" PERSONAL_FINANCE_PRODUCTION_URL="$invalid_origin" \
    bash "$provider" production-smoke
  grep -Fq 'HTTPS origin' "$temp_dir/stderr"
done
assert_fails env "${common_production[@]}" PERSONAL_FINANCE_TERRAFORM_CLOUDFLARE_ACCESS='{"allowed_emails":[]}' bash "$provider" production-deploy
assert_fails env "${common_production[@]}" PERSONAL_FINANCE_DEPLOY_DRY_RUN_ONLY=1 bash "$provider" production-deploy
assert_fails env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 bash "$operations_driver" production-apply
grep -Fq 'Validation-only' "$temp_dir/stderr"
revision="0123456789abcdef0123456789abcdef01234567"
assert_succeeds env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  PERSONAL_FINANCE_ROLLBACK_GIT_REVISION="$revision" \
  PERSONAL_FINANCE_ROLLBACK_VERSION_ID=sentinel-version ROLLBACK_REVISION="$revision" \
  bash "$provider" production-rollback
assert_fails env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  PERSONAL_FINANCE_ROLLBACK_GIT_REVISION="$revision" \
  PERSONAL_FINANCE_ROLLBACK_VERSION_ID=sentinel-version ROLLBACK_REVISION="${revision%?}8" \
  bash "$provider" production-rollback
grep -Fq "does not match" "$temp_dir/stderr"

# Use a separate repository layout so no test can invoke the real Wrangler.
sandbox="$temp_dir/release"
worker="$sandbox/workers/personal-finance-api"
release_provider="$sandbox/infra/personal-finance/scripts/provider-operation.sh"
mkdir -p "$(dirname "$release_provider")" "$worker/node_modules/.bin"
cp "$provider" "$release_provider"
cp "$repository_root/workers/personal-finance-api/wrangler.toml" "$worker/wrangler.toml"
cat >"$worker/node_modules/.bin/wrangler" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  "deploy --dry-run") exit 0 ;;
  "deploy --cwd")
    while [[ "$1" != --secrets-file ]]; do shift; done
    if [[ "$2" == */secrets.json && -n "${WRANGLER_OUTPUT_FILE_PATH:-}" ]]; then
      jq -e '.GOOGLE_CLIENT_ID and .GOOGLE_CLIENT_SECRET and (.FINANCE_ALLOWED_EMAILS | fromjson == ["owner@example.test"]) and (has("CANARY_PREVIEW_AUTH_TOKEN") | not)' "$2" >/dev/null
      printf '%s\n' '{"type":"deploy","worker_name":"personal-finance-api","version_id":"published"}' > "$WRANGLER_OUTPUT_FILE_PATH"
    else
      jq -e '.DATABASE_URL and .CANARY_PREVIEW_AUTH_TOKEN and (has("GOOGLE_CLIENT_ID") or has("GOOGLE_CLIENT_SECRET") or has("FINANCE_ALLOWED_EMAILS") | not)' "$2" >/dev/null
    fi
    ;;
  "versions deploy") [[ "$3" == "prior@100%" ]] ;;
  "deployments status")
    jq -n --arg id "$ACTIVE_VERSION" --argjson traffic "${TRAFFIC:-100}" '{versions:[{version_id:$id, percentage:$traffic}]}'
    ;;
  *) exit 1 ;;
esac
EOF
chmod 700 "$worker/node_modules/.bin/wrangler"
cat >"$fake_api_bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == --disable && "$2" == --proto && "$3" == '=https' && "${!#}" == https://* ]]
while [[ "$1" != --output ]]; do shift; done
case "${!#}" in
  */health) printf '%s\n' '{"status":"ok"}' >"$2" ;;
  */api/canary/household) printf '401' ;;
  */api/finance/auth/capabilities) [[ "$PERSONAL_FINANCE_SITE_URL" != https://thelongsum.com ]] && printf '%s' '{"methods":["google"]}' >"$2" ;;
  */api/auth/capabilities) [[ "$PERSONAL_FINANCE_SITE_URL" == https://thelongsum.com ]] && printf '%s' '{"methods":["google"]}' >"$2" ;;
  */api/v1/households) printf '%s' "${V1_STATUS:-404}" ;;
  *) exit 1 ;;
esac
EOF
printf '%s\n' '{"database_url":"postgresql://preview.invalid/database"}' >"$preview_context"
assert_succeeds env "${common_preview[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 \
  GOOGLE_CLIENT_ID=production GOOGLE_CLIENT_SECRET=production bash "$release_provider" preview-deploy
live=( "${common_production[@]}" PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 PATH="$fake_api_bin:$PATH" )
assert_succeeds env "${live[@]}" ACTIVE_VERSION=published bash "$release_provider" production-deploy
assert_fails env "${live[@]}" ACTIVE_VERSION=prior bash "$release_provider" production-deploy
assert_fails env "${live[@]}" ACTIVE_VERSION=published TRAFFIC=50 bash "$release_provider" production-deploy
assert_fails env "${live[@]}" bash "$release_provider" production-smoke
grep -Fq 'v1 route' "$temp_dir/stderr"
rollback=( "${live[@]}" PERSONAL_FINANCE_ROLLBACK_GIT_REVISION="$revision" ROLLBACK_REVISION="$revision"
  PERSONAL_FINANCE_ROLLBACK_VERSION_ID=prior )
assert_succeeds env "${rollback[@]}" ACTIVE_VERSION=prior bash "$release_provider" production-rollback
assert_fails env "${rollback[@]}" ACTIVE_VERSION=prior bash "$release_provider" production-smoke
grep -Fq 'v1 route' "$temp_dir/stderr"
assert_succeeds env "${rollback[@]}" ACTIVE_VERSION=prior V1_STATUS=401 bash "$release_provider" production-smoke
assert_succeeds env "${live[@]}" PERSONAL_FINANCE_SITE_URL=https://thelongsum.com V1_STATUS=401 bash "$release_provider" production-smoke
assert_succeeds env "${rollback[@]}" ACTIVE_VERSION=prior PERSONAL_FINANCE_PAGES_CLIENT_WITHDRAWN=1 bash "$release_provider" production-smoke
assert_fails env "${rollback[@]}" ACTIVE_VERSION=published bash "$release_provider" production-rollback


assert_succeeds env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  AGE_RECIPIENT=age1example CLOUDFLARE_ACCOUNT_ID=sentinel-id \
  NEON_DATABASE_URL_UNPOOLED=postgresql://production.invalid/database \
  R2_ACCESS_KEY_ID=sentinel-secret R2_DATABASE_BACKUPS_BUCKET_NAME=example-backups \
  R2_SECRET_ACCESS_KEY=sentinel-secret bash "$provider" backup-create

assert_succeeds env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  AGE_RECIPIENT=age1example CLOUDFLARE_ACCOUNT_ID=sentinel-id \
  CLOUDFLARE_R2_CREDENTIALS='{"schemaVersion":1,"accountId":"sentinel-id","accessKeyId":"managed-access","secretAccessKey":"managed-secret"}' \
  NEON_DATABASE_URL_UNPOOLED=postgresql://production.invalid/database \
  R2_DATABASE_BACKUPS_BUCKET_NAME=example-backups bash "$provider" backup-create

cat >"$fake_api_bin/mise" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ -z "${CLOUDFLARE_R2_CREDENTIALS:-}" ]]
[[ "$CLOUDFLARE_ACCOUNT_ID" == sentinel-id ]]
[[ "$R2_ACCESS_KEY_ID" == managed-access ]]
[[ "$R2_SECRET_ACCESS_KEY" == managed-secret ]]
EOF
chmod 700 "$fake_api_bin/mise"
assert_succeeds env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=0 PATH="$fake_api_bin:$PATH" \
  AGE_RECIPIENT=age1example CLOUDFLARE_ACCOUNT_ID=sentinel-id \
  CLOUDFLARE_R2_CREDENTIALS='{"schemaVersion":1,"accountId":"sentinel-id","accessKeyId":"managed-access","secretAccessKey":"managed-secret"}' \
  NEON_DATABASE_URL_UNPOOLED=postgresql://production.invalid/database \
  R2_DATABASE_BACKUPS_BUCKET_NAME=example-backups bash "$provider" backup-create

printf '%s\n' 'AGE-SECRET-KEY-TEST' >"$temp_dir/identity.txt"
chmod 600 "$temp_dir/identity.txt"
assert_succeeds env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  AGE_IDENTITY_FILE="$temp_dir/identity.txt" CLOUDFLARE_ACCOUNT_ID=sentinel-id \
  NEON_DATABASE_URL_UNPOOLED=postgresql://production.invalid/database \
  R2_ACCESS_KEY_ID=sentinel-secret R2_DATABASE_BACKUPS_BUCKET_NAME=example-backups \
  R2_SECRET_ACCESS_KEY=sentinel-secret RESTORE_DATABASE_URL=postgresql://scratch.invalid/database \
  RESTORE_DRILL_ID=drill-1 RESTORE_OBJECT_KEY=weekly/example.dump.age \
  RESTORE_TARGET_CLASS=scratch bash "$provider" restore-drill

assert_fails env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  AGE_IDENTITY_FILE="$temp_dir/identity.txt" CLOUDFLARE_ACCOUNT_ID=sentinel-id \
  NEON_DATABASE_URL_UNPOOLED=postgresql://same.invalid/database \
  R2_ACCESS_KEY_ID=sentinel-secret R2_DATABASE_BACKUPS_BUCKET_NAME=example-backups \
  R2_SECRET_ACCESS_KEY=sentinel-secret RESTORE_DATABASE_URL=postgresql://same.invalid/database \
  RESTORE_DRILL_ID=drill-1 RESTORE_OBJECT_KEY=weekly/example.dump.age \
  RESTORE_TARGET_CLASS=scratch bash "$provider" restore-drill
grep -Fq "differ from production" "$temp_dir/stderr"

assert_succeeds env PERSONAL_FINANCE_OPERATION_CHECK_ONLY=1 \
  POSTHOG_HOST=https://example.invalid POSTHOG_PERSONAL_API_KEY=sentinel-secret \
  POSTHOG_PROJECT_ID=1 POSTHOG_WRITE_KEY=sentinel-secret bash "$provider" alert-smoke

echo "Personal Finance provider operation boundary tests passed."
