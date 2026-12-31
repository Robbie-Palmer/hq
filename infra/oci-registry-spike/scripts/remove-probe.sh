#!/usr/bin/env bash
set -euo pipefail
package=pep-probe-56ca5853bd033503b00241ba
path="users/Robbie-Palmer/packages/container/$package"
digest=sha256:ee4e829c16289e850a3bad318e29db06cff98657f4184832fe8d1e5ea062f88e
gh api "$path" --jq '{name,visibility,created_at,version_count}'
gh api "$path/versions" | jq -e --arg digest "$digest" 'any(.[]; .name == $digest and (.metadata.container.tags | index("release") != null))'
gh api --method DELETE "$path"
status=$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/$path")
echo "Post-delete package status $status"
[[ $status == 404 ]]
