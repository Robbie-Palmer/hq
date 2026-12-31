#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $PROJECT_ID =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]
[[ $PACKAGE_VISIBILITY == private || $PACKAGE_VISIBILITY == public ]]
: "${GH_TOKEN:?}"
[[ $(gh api user --jq .login) == Robbie-Palmer ]]
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
export DOCKER_CONFIG="$work/docker"
mkdir "$DOCKER_CONFIG"
repo="ghcr.io/robbie-palmer/pep-$PROJECT_ID"
api="users/Robbie-Palmer/packages/container/pep-$PROJECT_ID"
printf '%s' "$GH_TOKEN" | oras login ghcr.io -u Robbie-Palmer --password-stdin
status=$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/$api")
case "$status" in
  404)
    echo 'PEP package access probe' > marker.txt
    oras push "$repo:bootstrap" marker.txt:text/plain
    ;;
  200) oras resolve "$repo:bootstrap" ;;
  *) echo "Package lookup failed ($status)" >&2; exit 1 ;;
esac
gh api "$api" --jq .visibility | grep -Fx "$PACKAGE_VISIBILITY"
