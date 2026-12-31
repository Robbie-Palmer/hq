#!/usr/bin/env bash
set -euo pipefail
[[ "$PACKAGE" =~ ^pep-probe-[0-9a-f]{24}$ ]]
path="users/$GITHUB_REPOSITORY_OWNER/packages/container/$PACKAGE"
gh api "$path" --jq '.visibility' | grep -Fx private
gh api --method DELETE "$path"
status=$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/$path")
[[ $status == 404 ]]
