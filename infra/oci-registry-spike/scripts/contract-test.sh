#!/usr/bin/env bash
set -euo pipefail
source versions.env
export PATH="$PWD/.cache/bin:$PATH"
work=$(mktemp -d)
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
upload=()
download=()
if [[ -z "${OCI_CANARY_REPOSITORY:-}" ]]; then
  jq 'del(.storage.storageDriver,.http.auth,.http.accessControl)' config/zot.json > "$work/config.json"
  container=$(docker create -p 127.0.0.1::5000 "$ZOT_IMAGE")
  docker cp "$work/config.json" "$container:/etc/zot/config.json"
  docker start "$container" >/dev/null
  endpoint=$(docker port "$container" 5000/tcp)
  curl -fsS --retry 3 --retry-all-errors "http://$endpoint/v2/" >/dev/null
  OCI_CANARY_REPOSITORY="$endpoint/pep/contract"
  upload+=(--to-plain-http)
  download+=(--from-plain-http)
fi
helm package fixtures/chart -d "$work"
node scripts/contract-fixtures.mjs "$work" "$(git rev-parse HEAD)"
cd "$work"
for tag in image chart model worker release; do
  digest=$(oras resolve --oci-layout "source:$tag")
  target="$OCI_CANARY_REPOSITORY:fixture-$tag-${digest:7:16}"
  oras cp -r --from-oci-layout --to-distribution-spec v1.1-referrers-tag "${upload[@]}" "source:$tag" "$target"
  oras cp -r --to-oci-layout --from-distribution-spec v1.1-referrers-tag "${download[@]}" "$OCI_CANARY_REPOSITORY@$digest" "restored:$tag"
  test "$(oras resolve --oci-layout "restored:$tag")" = "$digest"
done
node "$OLDPWD/scripts/contract-fixtures.mjs" "$work" verify
