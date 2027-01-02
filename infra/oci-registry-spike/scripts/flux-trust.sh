#!/usr/bin/env bash
set -euo pipefail
umask 077
source versions.env
bin=$PWD/.cache/bin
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
flux install --context "kind-$cluster" --components source-controller --watch-all-namespaces=false --timeout=4m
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
repo="127.0.0.1:$port/pep/config"
# Keep kind on the original Docker context during teardown.
registry_client() (
  export COSIGN_PASSWORD='' DOCKER_CONFIG="$work/docker"
  unset DOCKER_AUTH_CONFIG
  local client=$1
  shift
  "$bin/$client" "$@"
)
for key in builder release replacement; do
  registry_client cosign generate-key-pair --output-key-prefix "$key"
done
for key in release replacement; do
  k -n flux-system create secret generic "$key" --from-file="$key.pub"
done
publish() {
  local tag=$1
  printf 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: %s\n' "$tag" > config.yaml
  tar -czf config.tgz config.yaml
  registry_client oras push --ca-file tls.crt --export-manifest manifest.json "$repo:$tag" \
    config.tgz:application/vnd.cncf.flux.content.v1.tar+gzip
  digest="sha256:$(openssl dgst -sha256 -r manifest.json | cut -d' ' -f1)"
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
}
sign() {
  local signing_key=$1
  registry_client cosign sign --registry-cacert tls.crt --key "$signing_key.key" --yes \
    --tlog-upload=false --use-signing-config=false --new-bundle-format=false \
    --registry-referrers-mode=legacy "$repo@$digest"
}
promote() {
  local release_key=$1
  registry_client cosign verify --registry-cacert tls.crt --key builder.pub --insecure-ignore-tlog \
    "$repo@$digest" >/dev/null || return 1
  sign "$release_key"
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
publish unsigned
if promote release; then exit 1; fi
check_source unsigned release False
publish candidate
sign builder
check_source builder-only release False
promote release
# Reconcile the previously denied source after approval without moving its pin.
k -n flux-system annotate ocirepository/builder-only reconcile.fluxcd.io/requestedAt=approved
k -n flux-system wait ocirepository/builder-only --for=condition=Ready --timeout=90s
k -n flux-system get ocirepository/builder-only -o json | jq -e --arg digest "$digest" '
  .status.artifact.revision == $digest and
  any(.status.conditions[]; .type == "SourceVerified" and .status == "True")'
check_source retired replacement False
publish rotated
sign builder
promote replacement
check_source rotated replacement True
check_source old-trust release False
