#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/account-foundation-bootstrap-test.XXXXXX")"
trap 'rm -rf "$work_dir"' EXIT

mock_bin="$work_dir/bin"
request_log="$work_dir/requests"
mkdir -p "$mock_bin"

cat > "$mock_bin/curl" <<'MOCK_CURL'
#!/usr/bin/env bash
set -euo pipefail

method="GET"
output_file=""
while (($#)); do
  case "$1" in
    --request)
      method="$2"
      shift 2
      ;;
    --output)
      output_file="$2"
      shift 2
      ;;
    --header | --write-out | --data)
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

printf '%s\n' "$method" >> "$MOCK_REQUEST_LOG"

case "$MOCK_SCENARIO:$method" in
  existing:GET)
    printf '%s' '{"data":{"attributes":{"execution-mode":"local","auto-apply":false,"global-remote-state":false}}}' > "$output_file"
    printf '200'
    ;;
  mismatch:GET)
    printf '%s' '{"data":{"attributes":{"execution-mode":"remote","auto-apply":false,"global-remote-state":false}}}' > "$output_file"
    printf '200'
    ;;
  missing:GET)
    printf '%s' '{"errors":[{"status":"404"}]}' > "$output_file"
    printf '404'
    ;;
  missing:POST)
    printf '%s' '{"data":{"attributes":{"execution-mode":"local","auto-apply":false,"global-remote-state":false}}}' > "$output_file"
    printf '201'
    ;;
  unauthorized:GET)
    printf '%s' '{"errors":[{"status":"401"}]}' > "$output_file"
    printf '401'
    ;;
  *)
    echo "Unexpected mock request: $MOCK_SCENARIO $method" >&2
    exit 1
    ;;
esac
MOCK_CURL
chmod +x "$mock_bin/curl"

run_bootstrap() {
  local scenario="$1"
  MOCK_SCENARIO="$scenario" \
    MOCK_REQUEST_LOG="$request_log" \
    PATH="$mock_bin:$PATH" \
    TFE_TOKEN="test-bootstrap-secret" \
    bash "$script_dir/bootstrap-workspace.sh"
}

: > "$request_log"
existing_output="$(run_bootstrap existing)"
[[ "$existing_output" == "Verified the existing account-foundation HCP workspace." ]]
[[ "$(<"$request_log")" == "GET" ]]

: > "$request_log"
missing_output="$(run_bootstrap missing)"
[[ "$missing_output" == "Created the account-foundation HCP workspace in local execution mode." ]]
[[ "$(<"$request_log")" == $'GET\nPOST' ]]

: > "$request_log"
if mismatch_output="$(run_bootstrap mismatch 2>&1)"; then
  echo "Expected a mismatched existing workspace to fail." >&2
  exit 1
fi
[[ "$mismatch_output" == *"will not modify an existing workspace"* ]]

: > "$request_log"
if unauthorized_output="$(run_bootstrap unauthorized 2>&1)"; then
  echo "Expected an unauthorized workspace lookup to fail." >&2
  exit 1
fi
[[ "$unauthorized_output" == *"HTTP 401"* ]]

all_output="$existing_output$missing_output$mismatch_output$unauthorized_output"
if [[ "$all_output" == *"test-bootstrap-secret"* ]]; then
  echo "The bootstrap secret appeared in command output." >&2
  exit 1
fi

if grep -Eq 'DELETE|PATCH' "$request_log"; then
  echo "The bootstrap task attempted to modify or delete an existing workspace." >&2
  exit 1
fi

env CI=true \
  TF_API_TOKEN="test-state-token" \
  DOPPLER_TOKEN="test-doppler-token" \
  ACCOUNT_FOUNDATION_GITHUB_TOKEN="test-github-token" \
  GITHUB_TOKEN="inherited-github-token" \
  TFE_TOKEN="inherited-state-token" \
  TF_TOKEN_app_terraform_io="inherited-state-token" \
  bash "$script_dir/doppler-terraform-env.sh" plan bash -c '
    [[ "$TF_TOKEN_app_terraform_io" == "test-state-token" ]]
    [[ "$TFE_TOKEN" == "test-state-token" ]]
    [[ "$DOPPLER_TOKEN" == "test-doppler-token" ]]
    [[ "$GITHUB_TOKEN" == "test-github-token" ]]
  '

cat > "$mock_bin/doppler" <<'MOCK_DOPPLER'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$@" > "$DOPPLER_ARGS_LOG"
MOCK_DOPPLER
chmod +x "$mock_bin/doppler"

for mode_and_config in \
  "seed:ops_account_foundation_seed" \
  "plan:ops_account_foundation_plan" \
  "apply:ops_account_foundation"; do
  mode="${mode_and_config%%:*}"
  expected_config="${mode_and_config#*:}"
  doppler_args_log="$work_dir/doppler-$mode-args"

  env -u CI \
    -u DOPPLER_ACCOUNT_FOUNDATION_ENV_WRAPPED \
    -u DOPPLER_ACCOUNT_FOUNDATION_SEED_CONFIG \
    -u DOPPLER_ACCOUNT_FOUNDATION_PLAN_CONFIG \
    -u DOPPLER_ACCOUNT_FOUNDATION_APPLY_CONFIG \
    DOPPLER_ARGS_LOG="$doppler_args_log" \
    PATH="$mock_bin:$PATH" \
    bash "$script_dir/doppler-terraform-env.sh" "$mode" true

  grep -Fxq -- "$expected_config" "$doppler_args_log"
done

if CI=true bash "$script_dir/doppler-terraform-env.sh" invalid true 2>/dev/null; then
  echo "Expected an unknown credential mode to fail." >&2
  exit 1
fi

if missing_credential_output="$(
  env -u TF_API_TOKEN \
    -u DOPPLER_TOKEN \
    -u ACCOUNT_FOUNDATION_GITHUB_TOKEN \
    -u TF_TOKEN_app_terraform_io \
    -u TFE_TOKEN \
    -u GITHUB_TOKEN \
    CI=true \
    bash "$script_dir/doppler-terraform-env.sh" plan true 2>&1
)"; then
  echo "Expected missing plan credentials to fail." >&2
  exit 1
fi
[[ "$missing_credential_output" == *"TF_API_TOKEN is missing"* ]]

cat > "$work_dir/account-foundation-secrets.json" <<'FIXTURE'
{
  "ACCOUNT_FOUNDATION_GITHUB_TOKEN": {
    "computed": "fixture-github-token",
    "computedVisibility": "masked"
  },
  "DOPPLER_PROJECT": {
    "computed": "personal-site",
    "computedVisibility": "unmasked"
  },
  "DOPPLER_BOOTSTRAP_TOKEN": {
    "computed": "fixture-project-bootstrap-token",
    "computedVisibility": "masked"
  },
  "DOPPLER_BOOTSTRAP_TOKEN_CLOUDFLARE_ACCESS_OPS_PLAN": {
    "computed": "fixture-cloudflare-access-plan-writer",
    "computedVisibility": "masked"
  },
  "DOPPLER_BOOTSTRAP_TOKEN_CLOUDFLARE_ACCESS_OPS_DRIFT": {
    "computed": "fixture-cloudflare-access-drift-writer",
    "computedVisibility": "masked"
  },
  "DOPPLER_BOOTSTRAP_TOKEN_CLOUDFLARE_ACCESS_OPS_APPLY": {
    "computed": "fixture-cloudflare-access-apply-writer",
    "computedVisibility": "masked"
  },
  "GH_BOOTSTRAP_TOKEN": {
    "computed": "fixture-github-bootstrap-token",
    "computedVisibility": "masked"
  },
  "CLOUDFLARE_ACCOUNT_ID": {
    "computed": "fixture-cloudflare-account-id",
    "computedVisibility": "unmasked"
  },
  "CLOUDFLARE_R2_AUDIT_API_TOKEN": {
    "computed": "fixture-r2-audit-token",
    "computedVisibility": "masked"
  },
  "MODEL_R2_ACCESS_KEY_ID": {
    "computed": "fixture-model-access",
    "computedVisibility": "masked"
  },
  "MODEL_R2_SECRET_ACCESS_KEY": {
    "computed": "fixture-model-secret",
    "computedVisibility": "masked"
  },
  "RAW_R2_ACCESS_KEY_ID": {
    "computed": "fixture-raw-access",
    "computedVisibility": "masked"
  },
  "RAW_R2_SECRET_ACCESS_KEY": {
    "computed": "fixture-raw-secret",
    "computedVisibility": "masked"
  },
  "R2_REGION": {
    "computed": "auto",
    "computedVisibility": "unmasked"
  },
  "WORK_GRAPH_ANALYTICS_SCHEDULE_ENABLED": {
    "computed": "false",
    "computedVisibility": "unmasked"
  },
  "CLOUDFLARE_TOKEN_PROVISIONER_TOKEN": {
    "computed": "fixture-cloudflare-token",
    "computedVisibility": "masked"
  },
  "CLOUDFLARE_BOOTSTRAP_TOKEN": {
    "computed": "fixture-cloudflare-worker-secret-handoff-token",
    "computedVisibility": "masked"
  },
  "DOPPLER_TOKEN": {
    "computed": "fixture-doppler-token",
    "computedVisibility": "masked"
  },
  "TF_API_TOKEN": {
    "computed": "fixture-terraform-token",
    "computedVisibility": "masked"
  }
}
FIXTURE

cat > "$work_dir/database-backup-secrets.json" <<'FIXTURE'
{
  "AGE_RECIPIENT": {
    "computed": "age1fixture",
    "computedVisibility": "unmasked"
  },
  "CLOUDFLARE_ACCOUNT_ID": {
    "computed": "fixture-account-id",
    "computedVisibility": "unmasked"
  },
  "NEON_DATABASE_URL_UNPOOLED": {
    "computed": "fixture-database-url",
    "computedVisibility": "masked"
  },
  "R2_DATABASE_BACKUPS_BUCKET_NAME": {
    "computed": "fixture-bucket",
    "computedVisibility": "unmasked"
  }
}
FIXTURE

cat > "$mock_bin/doppler" <<'MOCK_DOPPLER'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$SYNC_TEST_DIRECTORY/doppler-calls"
if [[ " $* " == *" --config prd_database_backup "* ]]; then
  cat "$SYNC_TEST_DIRECTORY/database-backup-secrets.json"
else
  cat "$SYNC_TEST_DIRECTORY/account-foundation-secrets.json"
fi
MOCK_DOPPLER
chmod +x "$mock_bin/doppler"

cat > "$mock_bin/gh" <<'MOCK_GH'
#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " != *" --repo Robbie-Palmer/hq "* ]]; then
  echo "Missing explicit GitHub repository: $*" >&2
  exit 1
fi
github_environment=""
for ((index = 1; index <= $#; index++)); do
  if [[ "${!index}" == "--env" ]]; then
    next_index=$((index + 1))
    github_environment="${!next_index}"
    break
  fi
done
if [[ "${1:-}" == "secret" && "${2:-}" == "list" ]]; then
  case "$github_environment" in
    production-database-backup)
      jq -n '[
        {name: "CLOUDFLARE_R2_CREDENTIALS"},
        {name: "STALE_SECRET"}
      ]'
      ;;
    production-work-graph-analytics)
      jq -n '[
        {name: "CLOUDFLARE_R2_AUDIT_API_TOKEN"},
        {name: "CLOUDFLARE_R2_MODEL_CREDENTIALS"},
        {name: "CLOUDFLARE_R2_RAW_CREDENTIALS"},
        {name: "STALE_SECRET"}
      ]'
      ;;
    *)
      echo '[]'
      ;;
  esac
  exit 0
fi
if [[ "${1:-}" == "variable" && "${2:-}" == "list" ]]; then
  echo '[]'
  exit 0
fi
if [[ "${2:-}" == "set" ]]; then
  printf '%s %s %s %s\n' "$1" "$2" "$3" "$5" >> "$SYNC_TEST_DIRECTORY/github-calls"
fi
if [[ "${2:-}" == "delete" ]]; then
  printf '%s %s %s %s\n' "$1" "$2" "$3" "$5" >> "$SYNC_TEST_DIRECTORY/github-calls"
fi
MOCK_GH
chmod +x "$mock_bin/gh"

: > "$work_dir/github-calls"
: > "$work_dir/doppler-calls"
SYNC_TEST_DIRECTORY="$work_dir" \
  PATH="$mock_bin:$PATH" \
  bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
    production-account-foundation-plan \
    production-account-foundation

for github_environment in \
  production-account-foundation-plan \
  production-account-foundation; do
  grep -Fxq -- "secret set DOPPLER_TOKEN $github_environment" "$work_dir/github-calls"
  grep -Fxq -- "secret set TF_API_TOKEN $github_environment" "$work_dir/github-calls"
  grep -Fxq -- "secret set ACCOUNT_FOUNDATION_GITHUB_TOKEN $github_environment" "$work_dir/github-calls"
  if grep -Fxq -- "variable set DOPPLER_PROJECT $github_environment" "$work_dir/github-calls"; then
    echo "The account-foundation sync exported reserved Doppler metadata." >&2
    exit 1
  fi
done

: > "$work_dir/doppler-calls"
SYNC_TEST_DIRECTORY="$work_dir" \
  PATH="$mock_bin:$PATH" \
  bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
    preview-personal-finance \
    production-personal-finance-plan \
    production-personal-finance-drift \
    production-personal-finance \
    production-personal-finance-backup \
    production-personal-finance-alerting

for project_and_config in \
  "personal-finance-operations preview" \
  "personal-finance ops" \
  "personal-finance drift" \
  "personal-finance apply" \
  "personal-finance backup" \
  "personal-finance-operations alerts"; do
  read -r project config <<<"$project_and_config"
  grep -Fxq -- \
    "secrets --project $project --config $config --json" \
    "$work_dir/doppler-calls"
done

: > "$work_dir/github-calls"
SYNC_TEST_DIRECTORY="$work_dir" \
  PATH="$mock_bin:$PATH" \
  bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
    production-work-graph-analytics

grep -Fxq -- \
  "secrets --project work-graph --config analytics --json" \
  "$work_dir/doppler-calls"

if grep -Fq -- "secret set " "$work_dir/github-calls"; then
  echo "Analytics variable sync must not overwrite bootstrap-managed credentials." >&2
  exit 1
fi
grep -Fxq -- \
  "variable set CLOUDFLARE_ACCOUNT_ID production-work-graph-analytics" \
  "$work_dir/github-calls"
grep -Fxq -- \
  "variable set R2_REGION production-work-graph-analytics" \
  "$work_dir/github-calls"
grep -Fxq -- \
  "variable set WORK_GRAPH_ANALYTICS_SCHEDULE_ENABLED production-work-graph-analytics" \
  "$work_dir/github-calls"
for secret_name in \
  CLOUDFLARE_R2_AUDIT_API_TOKEN \
  CLOUDFLARE_R2_MODEL_CREDENTIALS \
  CLOUDFLARE_R2_RAW_CREDENTIALS; do
  if grep -Fxq -- \
    "secret delete $secret_name production-work-graph-analytics" \
    "$work_dir/github-calls"; then
    echo "Analytics sync deleted bootstrap-managed secret: $secret_name" >&2
    exit 1
  fi
done
grep -Fxq -- \
  "secret delete STALE_SECRET production-work-graph-analytics" \
  "$work_dir/github-calls"

: > "$work_dir/github-calls"
SYNC_TEST_DIRECTORY="$work_dir" \
  PATH="$mock_bin:$PATH" \
  bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
    production-database-backup

grep -Fq -- \
  "--config prd_database_backup --json" \
  "$work_dir/doppler-calls"
if grep -Fxq -- \
  "secret delete CLOUDFLARE_R2_CREDENTIALS production-database-backup" \
  "$work_dir/github-calls"; then
  echo "Database-backup sync deleted its bootstrap-managed credential." >&2
  exit 1
fi
grep -Fxq -- \
  "secret delete STALE_SECRET production-database-backup" \
  "$work_dir/github-calls"

: > "$work_dir/github-calls"
SYNC_TEST_DIRECTORY="$work_dir" \
  PATH="$mock_bin:$PATH" \
  bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
    production-cloudflare-token-bootstrap

grep -Fxq -- \
  "secret set DOPPLER_BOOTSTRAP_TOKEN production-cloudflare-token-bootstrap" \
  "$work_dir/github-calls"
for writer_name in \
  DOPPLER_BOOTSTRAP_TOKEN_CLOUDFLARE_ACCESS_OPS_PLAN \
  DOPPLER_BOOTSTRAP_TOKEN_CLOUDFLARE_ACCESS_OPS_DRIFT \
  DOPPLER_BOOTSTRAP_TOKEN_CLOUDFLARE_ACCESS_OPS_APPLY; do
  grep -Fxq -- \
    "secret set $writer_name production-cloudflare-token-bootstrap" \
    "$work_dir/github-calls"
done
grep -Fxq -- \
  "secret set GH_BOOTSTRAP_TOKEN production-cloudflare-token-bootstrap" \
  "$work_dir/github-calls"
grep -Fxq -- \
  "secret set CLOUDFLARE_TOKEN_PROVISIONER_TOKEN production-cloudflare-token-bootstrap" \
  "$work_dir/github-calls"
grep -Fxq -- \
  "secret set CLOUDFLARE_BOOTSTRAP_TOKEN production-cloudflare-token-bootstrap" \
  "$work_dir/github-calls"
grep -Fxq -- \
  "variable set CLOUDFLARE_ACCOUNT_ID production-cloudflare-token-bootstrap" \
  "$work_dir/github-calls"
if grep -Fq -- "DOPPLER_TOKEN" "$work_dir/github-calls"; then
  echo "The token-bootstrap sync exported the config-reader credential." >&2
  exit 1
fi

jq '.CLOUDFLARE_BOOTSTRAP_TOKEN.computedVisibility = "unmasked"' \
  "$work_dir/account-foundation-secrets.json" > "$work_dir/unmasked-handoff.json"
mv "$work_dir/unmasked-handoff.json" "$work_dir/account-foundation-secrets.json"
: > "$work_dir/github-calls"
if unmasked_handoff_output="$(
  SYNC_TEST_DIRECTORY="$work_dir" \
    PATH="$mock_bin:$PATH" \
    bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
      production-cloudflare-token-bootstrap 2>&1
)"; then
  echo "Expected an unmasked Worker-secret handoff token to fail before sync." >&2
  exit 1
fi
[[ "$unmasked_handoff_output" == *"credential visibility mismatch: CLOUDFLARE_BOOTSTRAP_TOKEN"* ]]
if [[ -s "$work_dir/github-calls" ]]; then
  echo "The handoff visibility check ran after a partial sync." >&2
  exit 1
fi
jq '.CLOUDFLARE_BOOTSTRAP_TOKEN.computedVisibility = "masked"' \
  "$work_dir/account-foundation-secrets.json" > "$work_dir/masked-handoff.json"
mv "$work_dir/masked-handoff.json" "$work_dir/account-foundation-secrets.json"

jq '. + {
  "GITHUB_BOOTSTRAP_TOKEN": {
    "computed": "reserved-github-token",
    "computedVisibility": "masked"
  }
}' "$work_dir/account-foundation-secrets.json" > "$work_dir/reserved-secrets.json"
mv "$work_dir/reserved-secrets.json" "$work_dir/account-foundation-secrets.json"
: > "$work_dir/github-calls"
if reserved_name_output="$(
  SYNC_TEST_DIRECTORY="$work_dir" \
    PATH="$mock_bin:$PATH" \
    bash "$script_dir/../../../scripts/sync-doppler-github-envs.sh" \
      production-cloudflare-token-bootstrap 2>&1
)"; then
  echo "Expected a GitHub-reserved secret name to fail before sync." >&2
  exit 1
fi
[[ "$reserved_name_output" == *"Refusing to sync GitHub-reserved secret names"* ]]
if [[ -s "$work_dir/github-calls" ]]; then
  echo "The reserved GitHub secret check ran after a partial sync." >&2
  exit 1
fi

echo "Account-foundation bootstrap boundary tests passed."
