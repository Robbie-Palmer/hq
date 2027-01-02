#!/usr/bin/env bash
set -euo pipefail
umask 077
source versions.env
export PATH="$PWD/.cache/bin:$PATH"
work=$(mktemp -d)
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$work"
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
oras push --ca-file "$ca" --artifact-type application/vnd.pep.release.v1 "$repo:npm" package.tgz:application/gzip
for kind in image chart worker npm model; do
  target=$repo
  case "$kind" in
    model) target="$endpoint/spike/modelpack"; digest=$(jq -er .digest model/inspect.json) ;;
    npm) digest=$(oras resolve --ca-file "$ca" "$repo:npm") ;;
    *)
      digest=$(oras resolve --oci-layout "source:$kind")
      oras cp --from-oci-layout --to-ca-file "$ca" "source:$kind" "$repo:$kind"
      ;;
  esac
  mkdir "$kind-proof"
  (cd "$kind-proof" && node "$scripts/trust.mjs" "$kind" "$target" "$digest" "$revision" "$ca")
done
