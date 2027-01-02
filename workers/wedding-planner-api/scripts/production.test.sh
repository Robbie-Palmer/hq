#!/usr/bin/env bash
set -euo pipefail

# No live credentials or network. Deliberately omit GITHUB_ACTIONS from the fixture.
settings=(
  PATH="$PATH"
  DOPPLER_PROJECT=personal-site
  DOPPLER_CONFIG=ops_wedding_planner_prd
  BETTER_AUTH_SECRET=synthetic-only-preflight-secret-example
  GOOGLE_CLIENT_ID=test.apps.googleusercontent.com
  GOOGLE_CLIENT_SECRET=synthetic-only
  'WEDDING_ALLOWED_EMAILS=["owner@example.test"]'
  WEDDING_HYPERDRIVE_ID=00000000000000000000000000000000
  CLOUDFLARE_ACCOUNT_ID=synthetic
  CLOUDFLARE_API_TOKEN=synthetic
  DATABASE_URL=postgresql://example.test/planner
)

expect_rejection() {
  local mode="$1" expected="$2" message
  shift 2
  if message=$(env -i "${settings[@]}" "$@" bash scripts/production.sh "$mode" 2>&1); then
    echo "Unexpected success for $mode" >&2
    exit 1
  fi
  [[ "$message" == "$expected" ]] || {
    echo "Unexpected diagnostic for $mode" >&2
    exit 1
  }
}

env -i "${settings[@]}" bash scripts/production.sh preflight
expect_rejection preflight "Use the dedicated Wedding Planner production config." DOPPLER_CONFIG=prd
expect_rejection preflight "Missing production settings: GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET WEDDING_ALLOWED_EMAILS" \
  GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET= WEDDING_ALLOWED_EMAILS=
expect_rejection preflight "Configure at least one approved Google account." WEDDING_ALLOWED_EMAILS='[]'
expect_rejection deploy "Use the protected Wedding Planner production workflow."
expect_rejection deploy "Use the protected Wedding Planner production workflow." \
  GITHUB_ACTIONS=true GITHUB_REF=refs/heads/other
pair='WEDDING_SHARED_PLAN={"owner":"owner@example.test","partner":"partner@example.test"}'
emails='WEDDING_ALLOWED_EMAILS=["Partner@example.test","owner@example.test"]'
env -i "${settings[@]}" "$emails" "$pair" bash scripts/production.sh preflight
expect_rejection preflight "Choose two different approved accounts for the shared plan." "$pair"
expect_rejection preflight "Choose two different approved accounts for the shared plan." "$emails" \
  'WEDDING_SHARED_PLAN={"owner":"owner@example.test","partner":"Owner@example.test"}'
