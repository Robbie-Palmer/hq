#!/usr/bin/env bash
set -euo pipefail
[[ $# == 2 && "$2" =~ ^[1-9][0-9]*$ ]] || { echo "Supply a PR number" >&2; exit 2; }
mode="$1"
number="$2"
pi() {
  ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes pi@raspberrypi.tailaa0e46.ts.net \
    'sudo -n /opt/finance-signoff/entry.sh'
}
check() {
  local result
  result="$(echo "$number" | pi)"
  read -r status app head base <<< "$(jq -er '[.status,.app,.head,.base] | @tsv' <<< "$result")"
  [[ "$head" =~ ^[0-9a-f]{40}$ && "$base" =~ ^[0-9a-f]{40}$ ]] || exit 1
  [[ "$head" == "$(git rev-parse HEAD)" ]] || { echo "PR head differs from HEAD" >&2; exit 1; }
  echo "App $app on $head against $base returned $status"
}
check
if [[ "$mode" = verify ]]; then
  [[ "$status" = accepted && "$app" == "$(gh variable get FINANCE_SIGNOFF_APP_ID --repo Robbie-Palmer/hq)" ]]
  exit 0
fi
if [[ "$status" = accepted ]]; then exit 0; fi
[[ "$status" = run ]]
echo "Requesting full sign-off on Vector for PR #$number" >&2
request="$(printf '{"number":%s,"head":"%s","base":"%s"}' "$number" "$head" "$base")"
if [[ "$(hostname -s)" == vector-development ]]; then
  echo "$request" | sudo -n /opt/finance-signoff/entry.sh | pi
else
  echo "$request" | ssh -T -o StrictHostKeyChecking=yes root@vector-development.tailaa0e46.ts.net \
    /opt/finance-signoff/entry.sh | pi
fi
check
[[ "$status" = accepted ]]
