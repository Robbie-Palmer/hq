#!/usr/bin/env bash
set -euo pipefail

fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
root="$fixture/shell/apps/mac-mini"
legacy="$fixture/homelab/hosts/mac-mini"
mkdir -p "$root" "$legacy"
cp check-state.sh "$root/"
for stack in jellyfin media-automation silverbullet; do
  mkdir -p "$root/$stack" "$legacy/$stack"
  bash "$root/check-state.sh" "$stack"
  for item in .env data; do
    old="$legacy/$stack/$item"
    if [[ $item == data ]]; then mkdir "$old"; else touch "$old"; fi
    if bash "$root/check-state.sh" "$stack" 2>/dev/null; then
      echo "Missed legacy $stack/$item" >&2
      exit 1
    fi
    ln -s "$old" "$root/$stack/$item"
    bash "$root/check-state.sh" "$stack"
  done
done

for plist in */launchd/*.plist; do
  target=$(sed -n 's|.*<string>__MAC_MINI_ROOT__/\(.*\)</string>.*|\1|p' "$plist")
  [[ -f "$target" ]]
  bash -n "$target"
done
