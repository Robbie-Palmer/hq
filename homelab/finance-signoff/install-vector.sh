#!/usr/bin/env bash
# Run as an operator on Vector from a trusted checkout, after the offline smoke test.
set -euo pipefail
umask 077
target=/opt/finance-signoff
mirror="$(realpath "$1")"
base="$(git -C "$mirror" rev-parse "$2^{commit}")"
image="$(docker image inspect --format '{{.Id}}' "$3")"
node_path="$(realpath "$4")"
cd "$(dirname "$0")"
install -d -m 700 "$target"
install -m 600 vector.mjs policy.mjs inputs.sh run.sh key.mjs "$target/"
install -m 700 entry.sh "$target/"
nix-store --add-root "$target/node" --realise "$node_path" >/dev/null
bash inputs.sh "$mirror" "$base" > "$target/inputs.sha256"
echo "$image" > "$target/image.id"
cd "$target"
git init --bare --quiet mirror
if [[ ! -e vector.pem ]]; then
  node/bin/node key.mjs
fi
cat vector.pub image.id
