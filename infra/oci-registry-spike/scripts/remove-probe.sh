#!/usr/bin/env bash
set -euo pipefail
[[ $PACKAGE =~ ^pep-probe-[0-9a-f]{24}$ && $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]]
path="users/$GITHUB_REPOSITORY_OWNER/packages/container/$PACKAGE"
gh api "$path/versions" | jq -e --arg digest "$DIGEST" 'any(.[]; .name == $digest and (.metadata.container.tags | index("bootstrap") != null))'
gh api --method DELETE "$path"
status=$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/$path")
echo "Post-delete package status $status"
[[ $status == 404 ]]
