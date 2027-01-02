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
  source scripts/start-local-zot.sh
  OCI_CANARY_REPOSITORY="$endpoint/pep/contract"
  upload+=(--to-ca-file "$work/server.crt")
  download+=(--from-ca-file "$work/server.crt")
fi
helm package fixtures/chart -d "$work"
node scripts/contract-fixtures.mjs "$work" "$(git rev-parse HEAD)"
cd "$work"
for tag in image chart model worker release; do
  digest=$(oras resolve --oci-layout "source:$tag")
  target="$OCI_CANARY_REPOSITORY:fixture-$tag-${digest:7:16}"
  oras cp -r --from-oci-layout --to-distribution-spec v1.1-referrers-tag "${upload[@]}" "source:$tag" "$target"
  oras cp -r --to-oci-layout --from-distribution-spec v1.1-referrers-tag "${download[@]}" "$OCI_CANARY_REPOSITORY@$digest" "restored:$tag"
  [[ "$(oras resolve --oci-layout "restored:$tag")" == "$digest" ]]
done
node "$OLDPWD/scripts/contract-fixtures.mjs" "$work" verify
