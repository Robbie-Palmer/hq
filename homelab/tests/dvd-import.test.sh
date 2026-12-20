#!/usr/bin/env bash

set -euo pipefail

homelab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
asus_scripts="$homelab_root/hosts/asus-desktop/dvd-import/scripts"
receiver_files="$homelab_root/ansible/roles/dvd_import_receiver/files"
fixture_root="$(mktemp -d)"
trap 'rm -rf -- "$fixture_root"' EXIT

scripts=()
while IFS= read -r script; do
  scripts+=("$script")
done < <(find "$asus_scripts" "$receiver_files" -maxdepth 1 -type f -print | sort)

for script in "${scripts[@]}"; do
  bash -n "$script"
done
shellcheck "${scripts[@]}"

grep -F 'dvd-protection-status "$device"' \
  "$asus_scripts/dvd-source-stage-makemkv" >/dev/null
grep -F 'dvd-protection-status "$device"' \
  "$asus_scripts/dvd-source-stage-tv-makemkv" >/dev/null

media_root="$fixture_root/Media"
movie_name="Receiver QA (2099)"
movie_token="$(printf '%s' "$movie_name" | shasum -a 256 | cut -c1-16)"
encoded_movie="$(printf '%s' "$movie_name" | base64 | tr '+/' '-_' | tr -d '=\n')"
movie_incoming="$media_root/.dvd-import-incoming/$movie_token"
movie_helper="$receiver_files/dvd-library-accept"
placeholder_hash="$(printf '0%.0s' {1..64})"

state="$(DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$movie_helper" status "$movie_token" "$encoded_movie" "$placeholder_hash")"
[[ "$state" == "ready" ]]

mkdir -p "$movie_incoming"
printf '%s\n' "movie fixture" >"$movie_incoming/$movie_name.mkv"
movie_hash="$(shasum -a 256 "$movie_incoming/$movie_name.mkv" | awk '{ print $1 }')"
(
  cd "$movie_incoming"
  shasum -a 256 "$movie_name.mkv" >"$movie_name.mkv.sha256"
)
DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$movie_helper" publish "$movie_token" "$encoded_movie" "$movie_hash" >/dev/null
state="$(DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$movie_helper" status "$movie_token" "$encoded_movie" "$movie_hash")"
[[ "$state" == "published" ]]

traversal_name=".."
traversal_token="$(printf '%s' "$traversal_name" | shasum -a 256 | cut -c1-16)"
encoded_traversal="$(printf '%s' "$traversal_name" | base64 | tr '+/' '-_' | tr -d '=\n')"
if DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$movie_helper" status "$traversal_token" "$encoded_traversal" \
  "$placeholder_hash" >/dev/null 2>&1; then
  echo "The movie receiver accepted a parent-directory name." >&2
  exit 1
fi

series_name="Receiver Show (2099)"
season_number="01"
episode_stem="$series_name - S01E01"
episode_token="$(printf '%s' "$series_name|$season_number|$episode_stem" | shasum -a 256 | cut -c1-16)"
encoded_series="$(printf '%s' "$series_name" | base64 | tr '+/' '-_' | tr -d '=\n')"
encoded_stem="$(printf '%s' "$episode_stem" | base64 | tr '+/' '-_' | tr -d '=\n')"
episode_incoming="$media_root/.dvd-import-incoming/tv-$episode_token"
tv_helper="$receiver_files/dvd-tv-library-accept"

mkdir -p "$episode_incoming"
printf '%s\n' "episode fixture" >"$episode_incoming/$episode_stem.mkv"
episode_hash="$(shasum -a 256 "$episode_incoming/$episode_stem.mkv" | awk '{ print $1 }')"
(
  cd "$episode_incoming"
  shasum -a 256 "$episode_stem.mkv" >"$episode_stem.mkv.sha256"
)
DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$tv_helper" publish "$episode_token" "$encoded_series" \
  "$season_number" "$encoded_stem" "$episode_hash" >/dev/null
state="$(DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$tv_helper" status "$episode_token" "$encoded_series" \
  "$season_number" "$encoded_stem" "$episode_hash")"
[[ "$state" == "published" ]]

traversal_series=".."
traversal_stem="Traversal - S01E01"
traversal_episode_token="$(printf '%s' "$traversal_series|01|$traversal_stem" | shasum -a 256 | cut -c1-16)"
encoded_traversal_series="$(printf '%s' "$traversal_series" | base64 | tr '+/' '-_' | tr -d '=\n')"
encoded_traversal_stem="$(printf '%s' "$traversal_stem" | base64 | tr '+/' '-_' | tr -d '=\n')"
if DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$tv_helper" status "$traversal_episode_token" "$encoded_traversal_series" \
  01 "$encoded_traversal_stem" "$placeholder_hash" >/dev/null 2>&1; then
  echo "The TV receiver accepted a parent-directory series name." >&2
  exit 1
fi

dispatcher="$receiver_files/dvd-import-ssh-dispatch"
if HOME="$fixture_root" SSH_ORIGINAL_COMMAND="/bin/sh -c id" \
  "$dispatcher" >/dev/null 2>&1; then
  echo "The SSH dispatcher accepted an unrelated command." >&2
  exit 1
fi

mkdir -p "$fixture_root/.local/bin"
fake_movie_helper="$fixture_root/.local/bin/dvd-library-accept"
printf '%s\n' '#!/bin/bash' 'printf "%s\n" "$*"' >"$fake_movie_helper"
chmod 0700 "$fake_movie_helper"
dispatch_output="$(HOME="$fixture_root" SSH_ORIGINAL_COMMAND="$fake_movie_helper status token encoded hash" \
  "$dispatcher")"
[[ "$dispatch_output" == "status token encoded hash" ]]

rsync_receiver="$receiver_files/dvd-import-rsync-receive"
if "$rsync_receiver" movie 0123456789abcdef --server -dte.LsfxCIvu \
  --no-r --delete --partial . /tmp/not-the-media-store/ >/dev/null 2>&1; then
  echo "The rsync receiver accepted an unrelated destination." >&2
  exit 1
fi

echo "DVD import checks passed."
