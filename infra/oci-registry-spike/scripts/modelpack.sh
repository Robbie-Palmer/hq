#!/usr/bin/env bash
set -euo pipefail
umask 077
unset DOCKER_AUTH_CONFIG
work=$1
endpoint=$2
root=$(git rev-parse --show-toplevel)
pipeline="$root/ml-pipelines/writing-editor-evaluation"
source "$root/infra/oci-registry-spike/versions.env"
[[ "$(kit version | head -1)" == "Version: $KITOPS_VERSION" ]]
repo="$endpoint/spike/modelpack"
export HOME="$work/home"
export DOCKER_CONFIG="$work/home/.docker"
mkdir -p "$HOME" "$work/source"
if [[ -n "${3:-}" ]]; then
  transport=(--tls-cert "$3")
  registry=(--ca-file "$3")
else
  [[ "$endpoint" =~ ^localhost:[0-9]+$ ]]
  transport=(--plain-http)
  registry=(--plain-http)
  read -r password
  printf "%s" "$password" | oras login --plain-http -u spike --password-stdin "$endpoint"
  for client in producer consumer; do
    printf "%s" "$password" | kit --config "$work/$client" login --plain-http -u spike --password-stdin "$endpoint"
  done
  unset password
fi
cd "$work"
for metadata in "$pipeline/"*model-manifest.json; do
  decoded=$(basename "$metadata").config.json
  jq -er ".config.data" "$metadata" | base64 -d > "$decoded"
  [[ "$(jq -r .config.size "$metadata")" == "$(wc -c < "$decoded")" ]]
  [[ "$(jq -r .config.digest "$metadata")" == "sha256:$(sha256sum "$decoded" | cut -d" " -f1)" ]]
  jq -e --slurpfile config "$decoded" '
    .annotations["me.robbiepalmer.modelpack.spec-version"] == "v0.0.7" and
    [.layers[].digest] == $config[0].modelfs.diffIds' "$metadata" >/dev/null
done
cp "$root/infra/oci-registry-spike/fixtures/modelpack/Kitfile" source/
cp "$pipeline"/{dvc.lock,uv.lock,model-manifest.json} source/
dd if=/dev/zero of=source/model.bin bs=1M count=16 status=none
printf 'def predict(): return 0\n' >source/predict.py
printf '{"fixture":true}\n' >source/config.json
printf '{"dataset":"synthetic://fixture"}\n' >source/reference.json
printf 'Synthetic weights. GECToR metadata is an evaluation-only example.\n' >source/README.md
jq -n --arg revision "$(git -C "$root" rev-parse HEAD)" '{revision:$revision, synthetic:true, expected:0}' >source/evaluation.json
producer() { kit --config "$work/producer" --progress none "$@"; }
producer pack --use-model-pack --layer-format raw -t "$repo:candidate" source
producer inspect "$repo:candidate" > inspect.json
digest=$(jq -er .digest inspect.json)
producer push "${transport[@]}" "$repo:candidate"
[[ "$(oras resolve "${registry[@]}" "$repo:candidate")" == "$digest" ]]
oras manifest fetch "${registry[@]}" "$repo@$digest" > manifest.json
[[ "$digest" == "sha256:$(sha256sum manifest.json | cut -d" " -f1)" ]]
config=$(jq -er .config.digest manifest.json)
oras blob fetch "${registry[@]}" "$repo@$config" -o kit.config.json
jq -e --slurpfile config kit.config.json '
  .artifactType == "application/vnd.cncf.model.manifest.v1+json" and
  .config.mediaType == "application/vnd.cncf.model.config.v1+json" and
  [.layers[].digest] == $config[0].modelfs.diffIds and
  all(.layers[]; .mediaType | endswith(".raw"))' manifest.json >/dev/null
weight=$(jq -er '.layers[] | select(.mediaType == "application/vnd.cncf.model.weight.v1.raw").digest' manifest.json)
oras blob fetch "${registry[@]}" "$repo@$weight" -o weight.bin
cmp source/model.bin weight.bin
openssl genpkey -algorithm ED25519 -out signing.key
openssl pkey -in signing.key -pubout -out trusted.pem
openssl pkeyutl -sign -rawin -inkey signing.key -in manifest.json -out signature
oras attach "${registry[@]}" --artifact-type application/vnd.pep.signature.v1 "$repo@$digest" signature:application/octet-stream
sig=$(oras discover "${registry[@]}" --format json "$repo@$digest" | jq -er '.referrers[] | select(.artifactType=="application/vnd.pep.signature.v1").digest')
oras pull "${registry[@]}" "$repo@$sig" -o evidence
openssl pkeyutl -verify -rawin -pubin -inkey trusted.pem -in manifest.json -sigfile evidence/signature
oras tag "${registry[@]}" "$repo@$digest" promoted
[[ "$(oras resolve "${registry[@]}" "$repo:promoted")" == "$digest" ]]
producer diff "${transport[@]}" "$repo:candidate" "remote://$repo:promoted"
kit --config "$work/consumer" unpack "${transport[@]}" "$repo@$digest" --filter=model -d selected
cmp source/model.bin selected/model.bin
cmp source/config.json selected/config.json
[[ $(find selected -type f | wc -l) == 2 ]]
kit --config "$work/consumer" pull "${transport[@]}" "$repo@$digest"
kit --config "$work/consumer" unpack "$repo@$digest" -d restored
for file in source/*; do
  [[ "$file" == source/Kitfile ]] || cmp "$file" "restored/${file#source/}"
done
