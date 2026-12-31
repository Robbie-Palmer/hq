#!/usr/bin/env bash
set -euo pipefail

mode=${1:?Specify --check or --apply}
app=${2:?Specify the application path}
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
bundle_id=local.vector.pairing-launcher

case "$mode" in
  --check | --apply) ;;
  *) printf 'Unknown install mode %s\n' "$mode" >&2; exit 2 ;;
esac

if [[ -e "$app" || -L "$app" ]]; then
  installed_id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null) || installed_id=
  if [[ -L "$app" || "$installed_id" != "$bundle_id" ]]; then
    printf 'An unrelated file or app already exists at %s\n' "$app" >&2
    exit 1
  fi
  if cmp -s "$source_dir/Info.plist" "$app/Contents/Info.plist" &&
    cmp -s "$source_dir/Reconnect.swift" "$app/Contents/Resources/Reconnect.swift" &&
    [[ -x "$app/Contents/MacOS/vector-pairing" ]] &&
    /usr/bin/codesign --verify --strict "$app" 2>/dev/null; then
    printf 'current\n'
    exit 0
  fi
fi

if [[ "$mode" == --check ]]; then
  printf 'needs install\n'
  exit 0
fi

if ! /usr/bin/xcrun --find swiftc >/dev/null; then
  printf 'Install the macOS Command Line Tools before building Reconnect to Vector.\n' >&2
  exit 1
fi

staging_dir=$(mktemp -d "${app%/*}/.vector-reconnect.XXXXXXXX")
staged_app="$staging_dir/Reconnect to Vector.app"
previous_app="$staging_dir/previous.app"

cleanup() {
  if [[ -d "$previous_app" && ! -e "$app" ]]; then
    if ! mv "$previous_app" "$app"; then
      printf 'The previous app is still available at %s\n' "$previous_app" >&2
      return 1
    fi
  fi
  rm -rf "$staging_dir"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$staged_app/Contents/MacOS" "$staged_app/Contents/Resources"
cp "$source_dir/Info.plist" "$staged_app/Contents/Info.plist"
cp "$source_dir/Reconnect.swift" "$staged_app/Contents/Resources/Reconnect.swift"
/usr/bin/plutil -lint "$staged_app/Contents/Info.plist" >/dev/null
/usr/bin/swiftc -O "$staged_app/Contents/Resources/Reconnect.swift" -o "$staged_app/Contents/MacOS/vector-pairing"
/usr/bin/codesign --force --sign - "$staged_app"
/usr/bin/codesign --verify --strict "$staged_app"

if [[ -d "$app" ]]; then
  mv "$app" "$previous_app"
fi
mv "$staged_app" "$app"
printf 'installed\n'
