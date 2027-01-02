#!/usr/bin/env bash
set -euo pipefail
umask 077
source versions.env
export PATH="$PWD/.cache/bin:$PATH"
work=$(mktemp -d)
container=""
cleanup() {
  local original=$? cleanup_status=0
  if [[ -n "$container" ]]; then
    docker rm -f "$container" >/dev/null || cleanup_status=$?
  fi
  rm -rf -- "$work" || cleanup_status=$?
  if (( original != 0 )); then exit "$original"; fi
  exit "$cleanup_status"
}
trap cleanup EXIT
source scripts/start-local-zot.sh
revision=$(git rev-parse HEAD)
scripts=$PWD/scripts
mkdir "$work/model"
bash scripts/modelpack.sh "$work/model" "$endpoint" "$work/server.crt"
helm package fixtures/chart -d "$work"
node scripts/contract-fixtures.mjs "$work" "$revision"
cd "$work"
export HOME="$work" DOCKER_CONFIG="$work/.docker" COSIGN_PASSWORD=''
unset DOCKER_AUTH_CONFIG
cosign generate-key-pair
cosign generate-key-pair --output-key-prefix promotion
ca=$work/server.crt
mkdir package
printf '{"name":"pep-fixture","version":"1.0.0","main":"index.js"}\n' >package/package.json
printf 'module.exports = 42;\n' >package/index.js
tar czf package.tgz package
repo=$endpoint/spike/trust
oras push --ca-file "$ca" --export-manifest npm.json --artifact-type application/vnd.pep.release.v1 "$repo:npm" package.tgz:application/gzip
for kind in image chart worker npm model; do
  mkdir "$kind-proof"
  root="$kind-proof/expected.json"
  case "$kind" in
    model) cp model/manifest.json "$root" ;;
    npm) cp npm.json "$root" ;;
    *)
      oras manifest fetch --oci-layout "source:$kind" > "$root"
      oras cp --from-oci-layout --to-ca-file "$ca" "source:$kind" "$repo:$kind"
      ;;
  esac
  jq -n --arg kind "$kind" --arg port "${endpoint#127.0.0.1:}" --arg revision "$revision" \
    '{kind: $kind, port: $port, revision: $revision}' > "$kind-proof/fixture.json"
  (cd "$kind-proof" && node "$scripts/trust.mjs")
done
