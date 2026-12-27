#!/usr/bin/env bash
# Read the public pin bundle emitted by install-vector.sh on stdin.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
target=/opt/finance-signoff
install -d -m 700 "$target"
install -m 600 pi.mjs policy.mjs github.mjs register.mjs "$target/"
install -m 700 entry.sh "$target/"
bundle="$(mktemp)"
trap 'rm -f "$bundle"' EXIT
cat > "$bundle"
openssl pkey -pubin -in "$bundle" -noout
tail -1 "$bundle" | grep -Eq '^sha256:[0-9a-f]{64}$'
sed '$d' "$bundle" > "$target/vector.pub"
tail -1 "$bundle" > "$target/image.id"
