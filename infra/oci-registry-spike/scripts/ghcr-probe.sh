#!/usr/bin/env bash
set -euo pipefail
root=$PWD
source versions.env
export PATH="$root/.cache/bin:$PATH"
work=$(mktemp -d)
export DOCKER_CONFIG="$work/docker" HELM_CONFIG_HOME="$work/helm"
mkdir -p "$DOCKER_CONFIG"
cd "$work"
containers=()
cleanup() {
  for id in "${containers[@]}"; do docker rm -fv "$id" >/dev/null; done
  rm -rf "$work"
}
trap cleanup EXIT
jq 'del(.storage.storageDriver,.http.auth,.http.accessControl,.extensions)|.storage.rootDirectory="/tmp/zot"' "$root/config/zot.json" > config.json
start_zot() {
  id=$(docker create --user 65532:65532 --tmpfs /tmp:mode=1777 -p 127.0.0.1::5000 "$ZOT_IMAGE" serve /config.json)
  containers+=("$id")
  docker cp config.json "$id:/config.json"
  docker start "$id" >/dev/null
  host=$(docker port "$id" 5000/tcp)
  curl -fsS --retry-all-errors --retry 5 --retry-connrefused "http://$host/v2/"
}
start_zot
dest=$host/restore
name=pep-probe-$(openssl rand -hex 12)
plain=()
from=()
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  owner=${GITHUB_REPOSITORY_OWNER,,}
  base=ghcr.io/$owner
  printf '%s' "$GH_TOKEN" | oras login ghcr.io -u "$owner" --password-stdin
  printf '%s' "$GH_TOKEN" | helm registry login ghcr.io -u "$owner" --password-stdin
  printf '%s' "$GH_TOKEN" | kit --config "$work/kit" login ghcr.io -u "$owner" --password-stdin
  printf '%s' "$GH_TOKEN" | kit --config "$work/fresh" login ghcr.io -u "$owner" --password-stdin
else
  start_zot
  base=$host
  plain=(--plain-http)
  from=(--from-plain-http)
fi
repo=$base/$name
echo "$repo"
echo "$name" > marker.txt
oras push "$repo:bootstrap" marker.txt:text/plain
digest=$(oras resolve "$repo:bootstrap")
printf 'package=%s\ndigest=%s\n' "$name" "$digest" >> "$GITHUB_OUTPUT"
gh api "users/$GITHUB_REPOSITORY_OWNER/packages/container/$name" --jq '{visibility,version_count}'
oras pull "$repo@$digest" -o authenticated
cmp marker.txt authenticated/marker.txt
mkdir anonymous
if DOCKER_CONFIG="$work/anonymous" oras resolve "$repo:bootstrap" >anonymous/result 2>&1; then
  echo "Anonymous pull allowed. Reject private publication."
  exit 1
fi
grep -Ei 'denied|unauthorized|forbidden|401|403' anonymous/result
gh api "users/$GITHUB_REPOSITORY_OWNER/packages/container/$name" --jq .visibility | grep -Fx private
unset GH_TOKEN
cp -r "$root/fixtures/chart" chart
sed -i "s/^name:.*/name: $name/" chart/Chart.yaml
helm package chart
helm push "$name-0.1.0.tgz" "oci://$base" "${plain[@]}"
mkdir pull
helm pull "oci://$repo" --version 0.1.0 --destination pull "${plain[@]}"
cmp "$name-0.1.0.tgz" "pull/$name-0.1.0.tgz"
mkdir model
cp "$root/fixtures/model/Kitfile" model/
truncate -s 16M model/model.bin
kit --config "$work/kit" pack model --tag "$repo:model" --push "${plain[@]}" --progress none
kit --config "$work/fresh" unpack "$repo:model" --dir unpacked "${plain[@]}" --progress none
cmp model/model.bin unpacked/model.bin
echo 'test release' > release.txt
oras push "${plain[@]}" "$repo:release" release.txt:text/plain
digest=$(oras resolve "${plain[@]}" "$repo:release")
jq -n --arg hash "${digest#sha256:}" '{"_type":"https://in-toto.io/Statement/v1",subject:[{name:"release",digest:{sha256:$hash}}],predicateType:"https://example.org/probe/v1",predicate:{fixture:true}}' > statement.json
export COSIGN_PASSWORD="$(openssl rand -hex 24)"
cosign generate-key-pair
oras manifest fetch "${plain[@]}" "$repo@$digest" > manifest.json
for file in manifest statement; do
  cosign sign-blob --yes --tlog-upload=false --use-signing-config=false --key cosign.key --bundle "$file.bundle" "$file.json"
done
oras attach "${plain[@]}" --distribution-spec v1.1-referrers-tag --artifact-type application/vnd.example.signature "$repo@$digest" manifest.bundle
oras attach "${plain[@]}" --distribution-spec v1.1-referrers-tag --artifact-type application/vnd.example.attestation "$repo@$digest" statement.json statement.bundle
oras discover "${plain[@]}" --distribution-spec v1.1-referrers-tag --format json "$repo@$digest" | jq -er '.referrers | if length == 2 then .[].digest else error("missing evidence") end' | sort > expected
oras repo tags "${plain[@]}" "$repo" > tags
cat tags
while read -r tag; do
  oras cp "${from[@]}" --to-oci-layout "$repo:$tag" "layout:$tag"
done < tags
for sha in $(cat expected); do
  oras cp "${from[@]}" --to-oci-layout "$repo@$sha" "layout:${sha#sha256:}"
  oras cp --from-oci-layout --to-plain-http "layout:${sha#sha256:}" "$dest@$sha"
done
while read -r tag; do
  oras cp --from-oci-layout --to-plain-http "layout:$tag" "$dest:$tag"
  test "$(oras resolve "${plain[@]}" "$repo:$tag")" = "$(oras resolve --plain-http "$dest:$tag")"
done < tags
oras discover --plain-http --format json "$dest@$digest" | jq -r '.referrers[].digest' | sort > restored
diff expected restored
while read -r sha; do oras pull --plain-http "$dest@$sha" -o verify; done < restored
oras manifest fetch --plain-http "$dest@$digest" > verify/manifest.json
echo "${digest#sha256:}  verify/manifest.json" | sha256sum -c -
jq -e --arg hash "${digest#sha256:}" '.subject[0].digest.sha256 == $hash' verify/statement.json
for file in manifest statement; do
  cosign verify-blob --offline --insecure-ignore-tlog --key cosign.pub --bundle "verify/$file.bundle" "verify/$file.json"
done
oras pull --plain-http "$dest:release" -o verify
cmp release.txt verify/release.txt
helm pull "oci://$dest" --version 0.1.0 --destination verify --plain-http
cmp "$name-0.1.0.tgz" "verify/restore-0.1.0.tgz"
kit --config "$work/restore" unpack "$dest:model" --dir recovered --plain-http --progress none
cmp model/model.bin recovered/model.bin
echo PASS
