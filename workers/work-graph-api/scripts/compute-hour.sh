#!/usr/bin/env bash
set +x
set -euo pipefail

# Keep the infra key out of the Cloudflare process. No SQL connection is needed.
from=${1:-$(node -p 'new Date((Math.floor(Date.now()/3600000)-2)*3600000).toISOString().slice(0,13)+":00:00Z"')}
if [[ ! $from =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:00:00Z$ || $# -gt 1 ]]; then
  echo "Expected one UTC hour such as 2026-12-29T11:00:00Z" >&2
  exit 2
fi
to=$(node -e '
  const start = Date.parse(process.argv[1]);
  if (new Date(start).toISOString().replace(".000Z","Z") !== process.argv[1] ||
      start + 3600000 > Date.now()) process.exit(2);
  console.log(new Date(start+3600000).toISOString().replace(".000Z","Z"))
' "$from")
project=$(doppler secrets get WORK_GRAPH_NEON_PROJECT_ID --plain --project work-graph --config prd_work_graph)
[[ $project =~ ^[a-z0-9-]+$ ]]
seconds=$(doppler run --project work-graph --config prd_work_graph_infra -- bash -eu -c '
  printf "header = \"Authorization: Bearer %s\"\n" "$NEON_API_KEY" |
    curl -fsS --max-time 30 --config - --get https://console.neon.tech/api/v2/consumption_history/v2/projects \
      --data-urlencode "org_id=$NEON_ORG_ID" --data-urlencode "project_ids=$1" \
      --data-urlencode "from=$2" --data-urlencode "to=$3" \
      --data-urlencode granularity=hourly --data-urlencode metrics=compute_unit_seconds
' _ "$project" "$from" "$to" | jq -ce --arg project "$project" --arg from "$from" --arg to "$to" '
  [.projects[] | select(.project_id==$project) | .periods[].consumption[]
    | select(.timeframe_start==$from and .timeframe_end==$to)
    | .metrics[] | select(.metric_name=="compute_unit_seconds") | .value]
  | if length==1 and (.[0]|type)=="number" then .[0]
    else error("No unique Neon measurement for this hour. Try an earlier hour.") end')
bash scripts/diagnostics.sh --from "$from" --to "$to" --observer |
  jq -ce --argjson seconds "$seconds" '{
    from, to, computeUnitSeconds:$seconds, computeUnitHours:($seconds/3600),
    truncated, apiMinutesWithQueries, usageByRoute, observer, analyticsRuns, hyperdrivePools, hyperdriveQueryErrors
  }'
