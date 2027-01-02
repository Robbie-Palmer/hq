#!/usr/bin/env bash
set -euo pipefail
umask 077
source versions.env
bin=$PWD/.cache/bin
signer=$PWD/scripts/flux-signer.jq
fixtures=$PWD/fixtures/recovery
recovery=$PWD/scripts/flux-recovery.sh
work=$(mktemp -d)
cluster="pep-trust-$(openssl rand -hex 6)"
export KUBECONFIG="$work/kubeconfig" KIND_EXPERIMENTAL_PROVIDER=docker
forward=""
cleanup() {
  local original=$? status=0
  if [[ -n "$forward" ]]; then kill "$forward" 2>/dev/null || true; fi
  kind delete cluster --name "$cluster" || status=$?
  rm -rf -- "$work" || status=$?
  if (( original )); then exit "$original"; fi
  exit "$status"
}
trap cleanup EXIT
kind create cluster --name "$cluster" --wait 120s
k() { kubectl --context "kind-$cluster" "$@"; }
flux install --context "kind-$cluster" --components source-controller,kustomize-controller --watch-all-namespaces=false --timeout=4m
jq 'del(.storage.storageDriver,.http.auth,.http.accessControl,.extensions) |
  .http.tls = {cert:"/etc/zot/tls.crt", key:"/etc/zot/tls.key"}' config/zot.json > "$work/config.json"
cd "$work"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
  -subj /CN=zot.default.svc -addext 'subjectAltName=DNS:zot.default.svc,IP:127.0.0.1' \
  -keyout tls.key -out tls.crt
k create secret generic zot --from-file=config.json --from-file=tls.key --from-file=tls.crt
k run zot --image="$ZOT_IMAGE" --port=5000 --expose --overrides='{
  "spec":{"automountServiceAccountToken":false,
    "volumes":[{"name":"tls","secret":{"secretName":"zot"}}],
    "containers":[{"name":"zot","image":"'"$ZOT_IMAGE"'","ports":[{"containerPort":5000}],
      "readinessProbe":{"tcpSocket":{"port":5000},"periodSeconds":2},
      "volumeMounts":[{"name":"tls","mountPath":"/etc/zot","readOnly":true}]}]}}'
k wait pod/zot --for=condition=Ready --timeout=180s
k -n flux-system create secret generic registry-ca --from-file=ca.crt=tls.crt
k port-forward pod/zot :5000 >forward.log 2>&1 &
forward=$!
for _ in {1..60}; do
  port=$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9]*\) .*/\1/p' forward.log)
  if [[ -n "$port" ]]; then break; fi
  sleep 1
done
[[ "$port" =~ ^[0-9]+$ ]] || { cat forward.log; exit 1; }
curl --disable --proto '=https' --cacert tls.crt --fail --silent --show-error \
  --retry 5 --retry-all-errors --max-time 5 "https://127.0.0.1:$port/v2/" >/dev/null
repo="127.0.0.1:$port/pep/config"
# Keep kind on the original Docker context during teardown.
publish() {
  local tag=$1
  sed "s/RELEASE_NAME/$tag/" "$fixtures/deployment.yaml" > config.yaml
  # Exclude AppleDouble sidecars which Flux would parse as additional YAML.
  COPYFILE_DISABLE=1 tar --format=ustar -czf config.tgz config.yaml
  [[ "$(tar -tzf config.tgz)" == config.yaml ]]
  DOCKER_CONFIG="$work/docker" "$bin/oras" push --ca-file tls.crt --export-manifest manifest.json "$repo:$tag" \
    config.tgz:application/vnd.cncf.flux.content.v1.tar+gzip
  digest="sha256:$(openssl dgst -sha256 -r manifest.json | cut -d' ' -f1)"
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
}
run_signer() {
  local role=$1
  shift
  jq -n --arg role "$role" --arg image "$COSIGN_IMAGE" \
    --argjson digests "$(jq -n --args '$ARGS.positional' -- "$@")" -f "$signer" | k create -f -
  local phase
  for _ in {1..100}; do
    phase=$(k get pod "$role" -o jsonpath='{.status.phase}')
    if [[ "$phase" == Succeeded || "$phase" == Failed ]]; then break; fi
    sleep 2
  done
  if [[ "$role" == unsigned-check ]]; then
    [[ "$phase" == Failed ]]
    k logs "$role" -c verify-builder 2>&1 | grep -Ei 'no (matching )?signatures'
    k get pod "$role" -o json | jq -e '
      any(.status.initContainerStatuses[]; .name == "verify-builder" and .state.terminated.exitCode > 0) and
      all(.status.initContainerStatuses[] | select(.name != "verify-builder"); .state.waiting != null)'
  else
    if [[ "$phase" != Succeeded ]]; then
      k get pod "$role" -o json | jq '.status.initContainerStatuses'
      k logs "$role" --all-containers=true
      return 1
    fi
    k logs "$role" -c public-key > "$role.pub"
    openssl pkey -pubin -in "$role.pub" -noout
  fi
  k delete pod "$role" --wait=true
}
check_source() {
  local name=$1 key=$2 expected=$3
  k -n flux-system create -f - <<YAML
apiVersion: source.toolkit.fluxcd.io/v1
kind: OCIRepository
metadata:
  name: $name
spec:
  interval: 1m
  url: oci://zot.default.svc:5000/pep/config
  ref:
    digest: $digest
  certSecretRef:
    name: registry-ca
  verify:
    provider: cosign
    secretRef:
      name: $key
YAML
  local resource="ocirepository/$name"
  if ! k -n flux-system wait "$resource" --for="condition=SourceVerified=$expected" --timeout=60s; then
    k -n flux-system get "$resource" -o json | jq '.status.conditions'
    return 1
  fi
  if [[ "$expected" == True ]]; then
    k -n flux-system wait "$resource" --for=condition=Ready --timeout=60s
    k -n flux-system get "$resource" -o json | jq -e --arg digest "$digest" '.status.artifact.revision == $digest'
  else
    k -n flux-system get "$resource" -o json | jq -e '.status.artifact == null and
      any(.status.conditions[]; .type == "SourceVerified" and .reason == "VerificationError")'
  fi
}
k create configmap registry-ca --from-file=ca.crt=tls.crt
publish candidate
candidate=$digest
publish rotated
rotated=$digest
run_signer builder "$candidate" "$rotated"
k create configmap builder-trust --from-file=ca.crt=tls.crt --from-file=builder.pub
publish unsigned
run_signer unsigned-check "$digest"
run_signer release "$candidate"
k -n flux-system create secret generic release --from-file=release.pub
check_source unsigned release False
digest=$rotated
check_source builder-only release False
run_signer replacement "$rotated"
k -n flux-system create secret generic replacement --from-file=replacement.pub
k -n flux-system patch ocirepository/builder-only --type=merge \
  -p '{"spec":{"verify":{"secretRef":{"name":"replacement"}}}}'
# Reconcile the previously denied source after approval without moving its pin.
k -n flux-system annotate ocirepository/builder-only reconcile.fluxcd.io/requestedAt=approved
k -n flux-system wait ocirepository/builder-only --for=condition=Ready --timeout=90s
k -n flux-system get ocirepository/builder-only -o json | jq -e --arg digest "$digest" '
  .status.artifact.revision == $digest and
  any(.status.conditions[]; .type == "SourceVerified" and .status == "True")'
check_source old-trust release False
digest=$candidate
check_source approved release True
# shellcheck source=scripts/flux-recovery.sh
source "$recovery"
exercise_delivery
k -n flux-system patch ocirepository/approved --type=merge \
  -p '{"spec":{"verify":{"secretRef":{"name":"replacement"}}}}'
k -n flux-system wait ocirepository/approved --for=condition=SourceVerified=False --timeout=90s
k -n flux-system get ocirepository/approved -o json | jq -e --arg digest "$candidate" '
  .metadata.generation as $generation |
  .status.artifact.revision == $digest and
  (["Ready", "SourceVerified"] - [.status.conditions[] |
    select(.observedGeneration == $generation and .status == "False" and
      .reason == "VerificationError") | .type]) == []'

recover_delivery

# A failed verification can leave the previous artifact in storage.
cache=/api/v1/namespaces/flux-system/services/http:source-controller:http/proxy/ocirepository/flux-system
old="$cache/approved/$candidate.tar.gz"
current="$cache/builder-only/$rotated.tar.gz"
k get --raw "$old" | tar -tzf - > old-files
grep -q 'config.yaml' old-files
k -n flux-system delete ocirepository approved --wait=true --timeout=60s
if k get --raw "$old" > /dev/null 2>cache-error; then
  echo "Withdrawn artifact still available after source deletion" >&2
  exit 1
fi
grep -Ei 'NotFound|404|could not find the requested resource' cache-error
k get --raw "$current" | tar -tzf - > current-files
grep -q 'config.yaml' current-files
check_source retired replacement False
assert_running rotated
