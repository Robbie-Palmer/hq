#!/usr/bin/env bash
# Sourced by flux-trust.sh only inside the disposable cluster.
# This helper shares the cluster wrapper and fixture pins with flux-trust.sh.
: "${bin:?}" "${work:?}" "${repo:?}" "${fixtures:?}" "${rotated:?}" "${candidate:?}"
delivery() { k -n flux-system "$@"; }

consumer() {
  local source=$1 sequence=$2
  cat <<YAML
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: consumer
  annotations:
    fixture.pep/sequence: "$sequence"
spec:
  interval: 1m
  retryInterval: 10s
  timeout: 90s
  prune: true
  serviceAccountName: fixture-reconciler
  targetNamespace: recovery
  sourceRef:
    kind: OCIRepository
    name: $source
YAML
}

# Read the verified generation and pin from the controller, never the cached URL alone.
eligible() {
  local name=$1 pin=$2 key=$3
  delivery get ocirepository "$name" -o json | jq -e --arg pin "$pin" --arg key "$key" '
    .metadata.generation as $generation |
    .spec.url == "oci://zot.default.svc:5000/pep/config" and
    .spec.ref.digest == $pin and .status.artifact.revision == $pin and
    .spec.verify.provider == "cosign" and .spec.verify.secretRef.name == $key and
    (.spec.suspend != true) and
    (["Ready", "SourceVerified"] - [.status.conditions[] |
      select(.observedGeneration == $generation and .status == "True") | .type]) == []
  ' >/dev/null
}

verify_release() {
  local pin=$1 key=$2 audience=$3
  DOCKER_CONFIG="$work/docker" "$bin/cosign" verify --registry-cacert tls.crt \
    --insecure-ignore-tlog --key "$key.pub" -a "authority=$key" -a "audience=$audience" \
    "$repo@$pin" >/dev/null
}

authorize() {
  local name=$1 pin=$2 key=$3 sequence=$4
  eligible "$name" "$pin" "$key" || return 1
  verify_release "$pin" "$key" recovery || return 1
  # Replace using resourceVersion, so a concurrent decision cannot be overwritten.
  delivery get configmap active-decision -o json | jq -e \
    --arg source "$name" --arg digest "$pin" --arg sequence "$sequence" '
      select((.data.sequence | tonumber) + 1 == ($sequence | tonumber)) |
      .data = {source: $source, digest: $digest, sequence: $sequence}
    ' | delivery replace -f -
}

expect_denied() {
  local name=$1 sequence=$2
  if consumer "$name" "$sequence" | delivery apply --server-side --dry-run=server -f - >decision.log 2>&1; then
    echo "Unexpected admission for $name at $sequence" >&2
    return 1
  fi
  grep -F 'Fixture promotion does not match the active decision' decision.log || { cat decision.log >&2; return 1; }
}

assert_running() {
  local release=$1
  k -n recovery rollout status deployment/marker --timeout=120s
  k -n recovery get pods -l app=marker -o json | jq -e --arg release "$release" '
    [.items[] | select(.metadata.deletionTimestamp == null)] |
    length == 1 and .[0].metadata.labels.release == $release and
    any(.[0].status.conditions[]; .type == "Ready" and .status == "True")'
}

await_rollout() {
  local pin=$1 release=$2
  if ! delivery wait kustomization/consumer --for="jsonpath={.status.lastAppliedRevision}=$pin" --timeout=90s; then
    delivery get kustomization/consumer -o json | jq '.status.conditions'
    return 1
  fi
  delivery wait kustomization/consumer --for=condition=Ready --timeout=60s
  assert_running "$release"
}

reject_repin() {
  if delivery patch ocirepository approved --type=merge --dry-run=server \
    -p '{"spec":{"ref":{"digest":null,"tag":"latest"}}}' >pin.log 2>&1; then
    return 1
  fi
  grep -F 'Fixture source must retain its registry' pin.log
}

exercise_delivery() {
  k apply -f "$fixtures/access.yaml"
  delivery create configmap active-decision --from-literal=source=none --from-literal=sequence=0
  k apply -f "$fixtures/admission.yaml"
  # Admission bindings propagate asynchronously.
  for _ in {1..30}; do
    if expect_denied unsigned 0 && reject_repin; then break; fi
    sleep 1
  done
  expect_denied unsigned 0
  reject_repin
  local principal=system:serviceaccount:flux-system:fixture-reconciler
  [[ "$(delivery auth can-i update configmaps --as="$principal")" == no ]]
  [[ "$(delivery auth can-i get secrets --as="$principal")" == no ]]
  if verify_release "$rotated" replacement another-environment; then exit 1; fi
  if eligible approved "$rotated" release; then exit 1; fi
  authorize builder-only "$rotated" replacement 1
  consumer builder-only 1 | delivery apply --server-side -f -
  await_rollout "$rotated" rotated
  authorize approved "$candidate" release 2
  consumer approved 2 | delivery apply --server-side -f -
  await_rollout "$candidate" candidate
  expect_denied builder-only 1
  delivery scale deployment/kustomize-controller --replicas=0
  delivery wait --for=delete pod -l app=kustomize-controller --timeout=90s
  delivery get pods -l app=kustomize-controller -o json | jq -e '.items | length == 0'
}

recover_delivery() {
  if eligible approved "$candidate" replacement; then exit 1; fi
  authorize builder-only "$rotated" replacement 3
  expect_denied approved 2
  expect_denied builder-only 1
  consumer builder-only 3 | delivery apply --server-side -f -
  assert_running candidate
  delivery scale deployment/kustomize-controller --replicas=1
  delivery rollout status deployment/kustomize-controller --timeout=120s
  await_rollout "$rotated" rotated
  expect_denied approved 3
}
