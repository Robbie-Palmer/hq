#!/usr/bin/env bash
set -euo pipefail

pipeline="${1:?Pass the pipeline name}"
pull_request_number="${2:?Pass the pull request number}"

git fetch origin main:refs/remotes/origin/main || echo "Failed to fetch origin/main"
diff="$(mise run //ml-pipelines:dvc -- metrics diff --md origin/main || echo "DVC diff failed")"
data_rows="$(grep -c '^|' <<<"$diff" || true)"

if [[ "$data_rows" -gt 2 ]]; then
  body="## $pipeline metrics diff"$'\n\n'"$diff"
else
  show="$(mise run //ml-pipelines:dvc -- metrics show --md || echo "DVC show failed")"
  body="## $pipeline metrics"$'\n\n'"$show"
fi

marker="<!-- dvc-metrics:$pipeline -->"
run_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
updated_at="$(date -u '+%Y-%m-%d %H:%M UTC')"
body="$marker"$'\n'"$body"$'\n\n'"_Updated by [ML Pipelines CI run ${GITHUB_RUN_NUMBER}]($run_url) at $updated_at._"
body_file="$(mktemp)"
trap 'rm -f "$body_file"' EXIT
printf '%s\n' "$body" >"$body_file"

comment_id="$(
  gh api "repos/${GITHUB_REPOSITORY}/issues/${pull_request_number}/comments" \
    --paginate \
    --jq ".[] | select(.body | startswith(\"$marker\")) | .id" \
    | tail -n 1
)"
if [[ -n "$comment_id" ]]; then
  gh api --method PATCH \
    "repos/${GITHUB_REPOSITORY}/issues/comments/$comment_id" \
    -F "body=@$body_file" >/dev/null
else
  gh pr comment "$pull_request_number" --body-file "$body_file"
fi
