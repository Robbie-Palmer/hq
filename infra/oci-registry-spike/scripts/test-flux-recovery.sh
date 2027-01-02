#!/usr/bin/env bash
set -euo pipefail
# No cluster or keys. Exercise the same status and compare-and-swap checks as the live drill.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bin=$work
fixtures=$work
repo=fixture.invalid
rotated=retained
candidate=candidate
source scripts/flux-recovery.sh

snapshot=$(jq -n '{
  metadata: {generation: 2},
  spec: {
    url: "oci://zot.default.svc:5000/pep/config", ref: {digest: "candidate"},
    verify: {provider: "cosign", secretRef: {name: "release"}}
  },
  status: {
    artifact: {revision: "candidate"},
    conditions: ["Ready","SourceVerified"] | map({type: ., status: "True", observedGeneration: 2})
  }
}')
k() {
  case "$*" in
    "-n flux-system get ocirepository approved -o json") echo "$observed" ;;
    "-n flux-system get configmap active-decision -o json")
      echo '{"metadata":{"resourceVersion":"42"},"data":{"sequence":"2"}}' ;;
    "-n flux-system replace -f -")
      jq -e '.metadata.resourceVersion == "42" and .data == {
        source: "approved", digest: "candidate", sequence: "3"
      }' > "$work/accepted" ;;
    *) return 1 ;;
  esac
}
verify_release() { [[ "$*" == "candidate release recovery" && "$valid" == yes ]]; }
reject() {
  if authorize approved candidate release "$1"; then
    echo "Unexpected promotion for $mutation at sequence $1" >&2
    exit 1
  fi
  [[ ! -s "$work/accepted" ]]
}
valid=yes
for mutation in '.metadata.generation += 1' '.spec.suspend = true' \
  '.spec.url = "oci://example.invalid/mirror"' '.spec.ref.digest = "other"' \
  '.status.artifact.revision = "other"' '.spec.verify.provider = "unknown"' \
  '.spec.verify.secretRef.name = "retired"' '.status.conditions[0].status = "False"' \
  '.status.conditions[1].observedGeneration = 1' 'del(.status.conditions[1])'; do
  observed=$(jq "$mutation" <<<"$snapshot")
  reject 3
done
observed=$snapshot
mutation=sequence
reject 2
reject 4
mutation=signature
valid=no
reject 3
valid=yes
authorize approved candidate release 3
grep -qx true "$work/accepted"
