#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export PATH="$work:$PATH" PROJECT_ID=sample SOURCE_PATH=workers/sample
export GITHUB_REF=refs/heads/main GITHUB_REPOSITORY=Robbie-Palmer/hq GITHUB_SHA
GITHUB_SHA=$(git rev-parse HEAD)
export GH_TOKEN=fixture COSIGN_PRIVATE_KEY=fixture COSIGN_PASSWORD=fixture
export RECORD="$work/calls" PACKAGE_VISIBILITY=private
cat > "$work/gh" <<'SH'
#!/usr/bin/env bash
echo "{\"name\":\"pep-sample\",\"visibility\":\"$VISIBILITY\"}"
SH
cat > "$work/oras" <<'SH'
#!/usr/bin/env bash
case $1 in
  login) cat >/dev/null ;;
  resolve)
    if [[ $DOCKER_CONFIG == */anonymous && $ANONYMOUS != allow ]]; then
      echo "$ANONYMOUS" >&2
      exit 1
    fi
    echo "sha256:${GITHUB_SHA}000000000000000000000000"
    ;;
  push) echo push >> "$RECORD" ;;
esac
SH
cat > "$work/git" <<'SH'
#!/usr/bin/env bash
echo archive >> "$RECORD"
exit 1
SH
chmod +x "$work"/{gh,oras,git}
check() {
  local visibility="$1" anonymous="$2" expected="$3"
  : > "$RECORD"
  if VISIBILITY="$visibility" ANONYMOUS="$anonymous" bash scripts/publish-project-artifacts.sh; then exit 1; fi
  [[ $(cat "$RECORD") == "$expected" ]]
}
check public allow ""
check private allow ""
check private timeout ""
check private unauthorized archive
PACKAGE_VISIBILITY=public check public allow archive
