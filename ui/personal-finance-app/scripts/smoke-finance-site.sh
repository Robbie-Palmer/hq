#!/usr/bin/env bash
set -euo pipefail

origin=https://thelongsum.com
verify_build=false
if [[ "${1:-}" == "--verify-build" ]]; then verify_build=true; fi
body="$(mktemp)"
trap 'rm -f "$body"' EXIT

check() {
  local url="$1" expected="$2" actual
  while true; do
    actual="$(curl --silent --show-error --max-time 20 --retry 2 \
      --output "$body" --write-out '%{response_code} %{redirect_url}' "$url")"
    actual="${actual% }"
    if [[ "$actual" == "$expected" ]]; then return 0; fi
    # A new Pages Function can still return the previous deployment's 404.
    if [[ "$verify_build" == true && "$url" == "$origin/api/auth/"* && "$actual" == "404" ]] && (( SECONDS < deadline )); then
      sleep 3
      continue
    fi
    echo "$url returned $actual (expected $expected)" >&2
    exit 1
  done
}

check "$origin/" "302 $origin/assettracker"
check "https://www.thelongsum.com/assettracker/accounts?tab=test" "301 $origin/assettracker/accounts?tab=test"
check "$origin/assettracker" 200
grep -Fq '<title>Asset Tracker</title>' "$body"
check "$origin/assettracker/accounts" 200
grep -Fq '<title>Accounts | Asset Tracker</title>' "$body"
# Pages can serve a previous deployment briefly after Wrangler returns.
deadline=$((SECONDS + 120))
if [[ "$verify_build" == true ]]; then
  build_id="$(<personal-finance-app/.next/BUILD_ID)"
  [[ -n "$build_id" ]]
  for page in personal-finance-app/out/assettracker.html personal-finance-app/out/assettracker/*.html; do
    path="${page#personal-finance-app/out}"
    url="$origin${path%.html}"
    check "$url" 200
    until grep -Fq -- "$build_id" "$body"; do
      if (( SECONDS >= deadline )); then
        echo "$url did not serve build $build_id" >&2
        exit 1
      fi
      sleep 3
      check "$url" 200
    done
  done
fi
check "$origin/api/auth/capabilities" 200
grep -Fq '"google"' "$body"
check "$origin/api/auth/get-session" 200
grep -qx 'null' "$body"
for route in recipes projects api/recipes api/finance/auth/get-session; do
  check "$origin/$route" 404
done
echo "Finance site checks passed."
