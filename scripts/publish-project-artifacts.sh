#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $PROJECT_ID =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]
[[ $SOURCE_PATH =~ ^[a-zA-Z0-9_-]+(/[a-zA-Z0-9_-]+)*$ ]]
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ && $GITHUB_REF == refs/heads/main ]]
[[ $GITHUB_REPOSITORY == Robbie-Palmer/hq ]]
[[ $PACKAGE_VISIBILITY == private || $PACKAGE_VISIBILITY == public ]]
: "${GH_TOKEN:?}" "${COSIGN_PRIVATE_KEY:?}" "${COSIGN_PASSWORD:?}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export DOCKER_CONFIG="$work/docker"
mkdir "$DOCKER_CONFIG" "$work/anonymous"
repo="ghcr.io/robbie-palmer/pep-$PROJECT_ID"
api="users/Robbie-Palmer/packages/container/pep-$PROJECT_ID"
printf '%s' "$GH_TOKEN" | oras login ghcr.io -u Robbie-Palmer --password-stdin

check_access() {
  gh api "$api" | jq -e --arg name "pep-$PROJECT_ID" --arg visibility "$PACKAGE_VISIBILITY" \
    '.visibility == $visibility and .name == $name' >/dev/null
  local digest
  digest=$(oras resolve "$repo:bootstrap")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
  if DOCKER_CONFIG="$work/anonymous" oras resolve "$repo@$digest" >"$work/result" 2>&1; then
    [[ $PACKAGE_VISIBILITY == public ]] && grep -Fxq "$digest" "$work/result"
  else
    [[ $PACKAGE_VISIBILITY == private ]] && grep -Eiq 'unauthorized|denied: requested access|403: Forbidden|401: Unauthorized' "$work/result"
  fi
}

check_access
git archive --format=tar.gz --output="$work/release.tar.gz" "$GITHUB_SHA" -- "$SOURCE_PATH"
cd "$work"
printf '%s' "$COSIGN_PRIVATE_KEY" > cosign.key
unset COSIGN_PRIVATE_KEY
hash=$(sha256sum release.tar.gz | cut -d' ' -f1)
jq -n --arg hash "$hash" --arg commit "$GITHUB_SHA" --arg path "$SOURCE_PATH" \
  '{"_type":"https://in-toto.io/Statement/v1",subject:[{name:"release.tar.gz",digest:{sha256:$hash}}],
    predicateType:"https://github.com/Robbie-Palmer/hq/component-archive/v1",
    predicate:{repository:"Robbie-Palmer/hq",commit:$commit,path:$path}}' > statement.json
for file in release.tar.gz statement.json; do
  cosign sign-blob --yes --tlog-upload=false --use-signing-config=false \
    --key cosign.key --bundle "$file.bundle" "$file"
done
check_access
oras push "$repo:$GITHUB_SHA" release.tar.gz:application/gzip \
  statement.json:application/vnd.in-toto+json release.tar.gz.bundle statement.json.bundle
