#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

fail() {
  echo "$1" >&2
  exit 1
}

case "${1:-}" in
  check)
    unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID DATABASE_URL
    export BETTER_AUTH_SECRET="synthetic-only-secret-for-packaging-tests"
    export GOOGLE_CLIENT_ID="test.apps.googleusercontent.com"
    export GOOGLE_CLIENT_SECRET="synthetic-test-secret"
    export WEDDING_ALLOWED_EMAILS='["owner@example.test"]'
    WEDDING_HYPERDRIVE_ID="00000000000000000000000000000000"
    ;;
  preflight|deploy)
    [[ "${DOPPLER_PROJECT:-}" == personal-site && "${DOPPLER_CONFIG:-}" == ops_wedding_planner_prd ]] ||
      fail "Use the dedicated Wedding Planner production config."
    if [[ "$1" == deploy ]]; then
      [[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_REF:-}" == refs/heads/main ]] ||
        fail "Use the protected Wedding Planner production workflow."
    fi
    missing=()
    for name in BETTER_AUTH_SECRET GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET WEDDING_ALLOWED_EMAILS WEDDING_HYPERDRIVE_ID CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN DATABASE_URL; do
      [[ -n "${!name:-}" ]] || missing+=("$name")
    done
    [[ "${#missing[@]}" == 0 ]] || fail "Missing production settings: ${missing[*]}"
    [[ "$DATABASE_URL" =~ ^postgres(ql)?:// && "${#BETTER_AUTH_SECRET}" -ge 32 &&
       "$GOOGLE_CLIENT_ID" == *.apps.googleusercontent.com ]] || fail "Invalid database or sign-in settings."
    ;;
  *) fail "Use check, preflight or deploy." ;;
esac

[[ "$WEDDING_HYPERDRIVE_ID" =~ ^[0-9a-f]{32}$ ]] || fail "Invalid Hyperdrive ID."
jq -en 'env.WEDDING_ALLOWED_EMAILS | fromjson | type == "array" and length > 0 and all(.[]; type == "string" and test("^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$"))' >/dev/null 2>&1 ||
  fail "Configure at least one approved Google account."

if [[ -n "${WEDDING_SHARED_PLAN:-}" ]]; then
  jq -en '
    (env.WEDDING_ALLOWED_EMAILS | fromjson | map(ascii_downcase)) as $approved |
    (env.WEDDING_SHARED_PLAN | fromjson) |
    (keys == ["owner","partner"]) and
    ([.owner,.partner] | map(ascii_downcase) | unique | length == 2 and (. - $approved | length == 0))
  ' >/dev/null 2>&1 || fail "Choose two different approved accounts for the shared plan."
fi

if [[ "$1" == preflight ]]; then
  echo "Wedding Planner production settings passed validation."
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
sed "s|^main = .*|main = \"$PWD/src/index.ts\"|" wrangler.toml > "$tmp/wrangler.toml"
printf '\n[[hyperdrive]]\nbinding = "HYPERDRIVE"\nid = "%s"\n' "$WEDDING_HYPERDRIVE_ID" >> "$tmp/wrangler.toml"
jq -n '{
  BETTER_AUTH_URL: "https://robbiepalmer.me",
  BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
  GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
  WEDDING_ALLOWED_EMAILS: env.WEDDING_ALLOWED_EMAILS,
  WEDDING_SHARED_PLAN: (env.WEDDING_SHARED_PLAN // "null")
}' > "$tmp/secrets.json"
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET WEDDING_ALLOWED_EMAILS WEDDING_SHARED_PLAN BETTER_AUTH_SECRET
wrangler="$PWD/node_modules/.bin/wrangler"
args=(--config "$tmp/wrangler.toml" --secrets-file "$tmp/secrets.json")
"$wrangler" deploy "${args[@]}" --dry-run --outdir "$tmp/bundle"
if [[ "$1" == check ]]; then exit 0; fi

# Keep the database connection out of the deployment and the API token out of Drizzle.
env -u CLOUDFLARE_API_TOKEN mise run --skip-deps //packages/wedding-planner-data:db:migrate
unset DATABASE_URL
WRANGLER_OUTPUT_FILE_PATH="$tmp/deploy.jsonl" "$wrangler" deploy "${args[@]}"
version="$(jq -ers '[.[] | select(.type == "deploy" and .worker_name == "wedding-planner-api")] | last | .version_id | select(type == "string" and length > 0)' "$tmp/deploy.jsonl")"
"$wrangler" deployments status --config "$tmp/wrangler.toml" --json |
  jq -e --arg id "$version" '(.versions | length) == 1 and .versions[0].version_id == $id and .versions[0].percentage == 100' >/dev/null ||
  fail "Unable to verify the active Worker version."
echo "Verified Wedding Planner production version $version."

# A direct request must reach Access, never the Worker's public health handler.
direct_status="$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' \
  https://wedding-planner-api.robbiepalmer95.workers.dev/health)"
[[ "$direct_status" == 401 || "$direct_status" == 403 ]] ||
  fail "Cloudflare Access did not deny the direct Worker request."

# Verify the public ingress without a session or private planning records.
base=https://robbiepalmer.me/api/wedding-plans
status="$(curl --silent --show-error --max-time 15 --output "$tmp/anonymous" --write-out '%{http_code}' "$base/v1/plan")"
[[ "$status" == 401 ]] && jq -e '.error.code == "authentication_required"' "$tmp/anonymous" >/dev/null ||
  fail "The site did not return the expected anonymous plan denial."
curl --fail --silent --show-error --max-time 15 -H 'Origin: https://robbiepalmer.me' \
  --json '{"provider":"google","callbackURL":"https://robbiepalmer.me/wedding-planner/readiness","disableRedirect":true}' \
  "$base/auth/sign-in/social" |
  jq -e '.url | startswith("https://accounts.google.com/") and contains("redirect_uri=https%3A%2F%2Frobbiepalmer.me%2Fapi%2Fwedding-plans%2Fauth%2Fcallback%2Fgoogle")' >/dev/null ||
  fail "Check the Wedding Planner Google callback and Pages routing."
echo "Verified anonymous denial and Google sign-in initiation through Pages."
