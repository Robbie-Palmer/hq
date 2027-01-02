#!/usr/bin/env bash

set -euo pipefail

homelab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
asus_scripts="$homelab_root/../nix/hosts/asus-desktop/dvd-import/scripts"
receiver_files="$homelab_root/../ansible/roles/dvd_import_receiver/files"
fixture_root="$(mktemp -d)"
trap 'rm -rf -- "$fixture_root"' EXIT

scripts=()
while IFS= read -r script; do
  scripts+=("$script")
done < <(find "$asus_scripts" "$receiver_files" -maxdepth 1 -type f -print | sort)

for script in "${scripts[@]}"; do
  bash -n "$script"
done
shellcheck "$0" "${scripts[@]}"

grep -F "dvd-protection-status \"\$device\"" \
  "$asus_scripts/dvd-source-stage-makemkv" >/dev/null
grep -F "dvd-protection-status \"\$device\"" \
  "$asus_scripts/dvd-source-stage-tv-makemkv" >/dev/null
grep -F "minimum_length=\"\$((10#\$minimum_length))\"" \
  "$asus_scripts/dvd-source-stage-tv-makemkv" >/dev/null
minimum_length=060
minimum_length="$((10#$minimum_length))"
[[ "$minimum_length" -eq 60 ]]

write_import_test_runtime() {
  local destination="$1"

  cat >"$destination/dvd-dev-runtime" <<'EOF'
ffprobe() {
  case "$*" in
    *stream=codec_name*) printf 'h264\n' ;;
    *stream=index*) printf '0\n' ;;
    *format=duration*) printf '700\n' ;;
    *) return 1 ;;
  esac
}

HandBrakeCLI() {
  local output=""

  while (($# > 0)); do
    if [[ "$1" == "--output" ]]; then
      output="$2"
      shift 2
    else
      shift
    fi
  done
  [[ -n "$output" ]]
  printf 'completed encode\n' >"$output"
  printf 'called\n' >>"$DVD_IMPORT_TEST_TRACE"
}

ssh() { printf 'published\n'; }
rsync() { echo 'Unexpected rsync call.' >&2; return 1; }
flock() { return 0; }
eject() { return 0; }
dvd-source-stage() { echo 'Unexpected movie source staging.' >&2; return 1; }
dvd-source-stage-tv() { echo 'Unexpected TV source staging.' >&2; return 1; }
EOF
}

prepare_import_test_script() {
  local source="$1"
  local destination="$2"

  mkdir -p "$destination"
  cp "$source" "$destination/$(basename -- "$source")"
  chmod 0700 "$destination/$(basename -- "$source")"
  write_import_test_runtime "$destination"
}

movie_case="$fixture_root/movie-retry"
prepare_import_test_script "$asus_scripts/dvd-import" "$movie_case/bin"
movie_work_root="$movie_case/work"
movie_completed_root="$movie_case/completed"
movie_name="-Retry Film (2099)"
movie_pending="$movie_work_root/$movie_name"
movie_source="$movie_pending/source/title.mkv"
movie_partial="$movie_pending/$movie_name.mkv.partial"
movie_trace="$movie_case/handbrake.trace"
movie_identity="$movie_case/id_ed25519"
mkdir -p "$(dirname -- "$movie_source")" "$movie_completed_root"
printf 'source\n' >"$movie_source"
printf '%s\n' "$movie_source" >"$movie_pending/.dvd-source-file"
printf 'readable but unfinished\n' >"$movie_partial"
: >"$movie_identity"
DVD_DEVICE=/dev/not-a-disc \
DVD_IMPORT_WORK_ROOT="$movie_work_root" \
DVD_IMPORT_COMPLETED_ROOT="$movie_completed_root" \
DVD_IMPORT_IDENTITY_FILE="$movie_identity" \
DVD_IMPORT_LOCK_FILE="$movie_case/import.lock" \
DVD_IMPORT_TEST_TRACE="$movie_trace" \
  "$movie_case/bin/dvd-import" "-Retry Film" 2099 >/dev/null
movie_completed="$movie_completed_root/$movie_name"
[[ "$(<"$movie_completed/$movie_name.mkv")" == "completed encode" ]]
[[ "$(<"$movie_trace")" == "called" ]]
(
  cd "$movie_completed"
  sha256sum --check -- "$movie_name.mkv.sha256" >/dev/null
)

checksum_case="$fixture_root/movie-checksum-mismatch"
prepare_import_test_script "$asus_scripts/dvd-import" "$checksum_case/bin"
checksum_work_root="$checksum_case/work"
checksum_completed_root="$checksum_case/completed"
checksum_name="Checksum Film (2099)"
checksum_pending="$checksum_work_root/$checksum_name"
checksum_file="$checksum_pending/$checksum_name.mkv.sha256"
checksum_identity="$checksum_case/id_ed25519"
mkdir -p "$checksum_pending" "$checksum_completed_root"
printf 'changed encoded media\n' >"$checksum_pending/$checksum_name.mkv"
printf '%064d  %s\n' 0 "$checksum_name.mkv" >"$checksum_file"
: >"$checksum_identity"
if DVD_DEVICE=/dev/not-a-disc \
  DVD_IMPORT_WORK_ROOT="$checksum_work_root" \
  DVD_IMPORT_COMPLETED_ROOT="$checksum_completed_root" \
  DVD_IMPORT_IDENTITY_FILE="$checksum_identity" \
  DVD_IMPORT_LOCK_FILE="$checksum_case/import.lock" \
  DVD_IMPORT_TEST_TRACE="$checksum_case/handbrake.trace" \
  "$checksum_case/bin/dvd-import" "Checksum Film" 2099 >/dev/null 2>&1; then
  echo "The movie importer replaced a mismatched checksum." >&2
  exit 1
fi
[[ "$(awk 'NR == 1 { print $1 }' "$checksum_file")" == "$(printf '%064d' 0)" ]]
[[ ! -e "$checksum_case/handbrake.trace" ]]

tv_case="$fixture_root/tv-retry"
prepare_import_test_script "$asus_scripts/dvd-import-tv" "$tv_case/bin"
tv_work_root="$tv_case/work"
tv_completed_root="$tv_case/completed"
series_name="-Retry Show (2099)"
job_name="$series_name - Season 01 - E01"
tv_pending="$tv_work_root/$job_name"
tv_source="$tv_pending/source/title01.mkv"
episode_stem="$series_name - S01E01"
episode_partial="$tv_pending/episodes/$episode_stem.mkv.partial"
tv_trace="$tv_case/handbrake.trace"
tv_identity="$tv_case/id_ed25519"
mkdir -p "$(dirname -- "$tv_source")" "$(dirname -- "$episode_partial")" \
  "$tv_pending/logs" "$tv_completed_root"
printf 'source\n' >"$tv_source"
printf '1\t700\ttitle01.mkv\n' >"$tv_pending/source/titles.tsv"
printf '1\ttitle01.mkv\t%s\t1\n' "$episode_stem" >"$tv_pending/episodes.tsv"
printf 'readable but unfinished\n' >"$episode_partial"
: >"$tv_identity"
DVD_DEVICE=/dev/not-a-disc \
DVD_IMPORT_TV_WORK_ROOT="$tv_work_root" \
DVD_IMPORT_TV_COMPLETED_ROOT="$tv_completed_root" \
DVD_IMPORT_IDENTITY_FILE="$tv_identity" \
DVD_IMPORT_LOCK_FILE="$tv_case/import.lock" \
DVD_IMPORT_TEST_TRACE="$tv_trace" \
  "$tv_case/bin/dvd-import-tv" "-Retry Show" 2099 1 1 h264 1 >/dev/null
tv_completed="$tv_completed_root/$job_name"
[[ "$(<"$tv_completed/episodes/$episode_stem.mkv")" == "completed encode" ]]
[[ "$(<"$tv_trace")" == "called" ]]
[[ ! -e "$tv_completed/selection.txt" ]]
awk -F '\t' 'NF != 4 || $4 != "1" { exit 1 }' "$tv_completed/episodes.tsv"
(
  cd "$tv_completed/episodes"
  sha256sum --check -- "$episode_stem.mkv.sha256" >/dev/null
)

tv_checksum="$tv_completed/episodes/$episode_stem.mkv.sha256"
printf '%064d  %s\n' 0 "$episode_stem.mkv" >"$tv_checksum"
if DVD_DEVICE=/dev/not-a-disc \
  DVD_IMPORT_TV_WORK_ROOT="$tv_work_root" \
  DVD_IMPORT_TV_COMPLETED_ROOT="$tv_completed_root" \
  DVD_IMPORT_IDENTITY_FILE="$tv_identity" \
  DVD_IMPORT_LOCK_FILE="$tv_case/import.lock" \
  DVD_IMPORT_TEST_TRACE="$tv_trace" \
  "$tv_case/bin/dvd-import-tv" "-Retry Show" 2099 1 1 h264 1 \
  >/dev/null 2>&1; then
  echo "The TV importer replaced a mismatched checksum." >&2
  exit 1
fi
[[ "$(awk 'NR == 1 { print $1 }' "$tv_checksum")" == "$(printf '%064d' 0)" ]]
[[ "$(wc -l <"$tv_trace")" -eq 1 ]]

if DVD_DEVICE=/dev/not-a-disc \
  DVD_IMPORT_TV_WORK_ROOT="$tv_work_root" \
  DVD_IMPORT_TV_COMPLETED_ROOT="$tv_completed_root" \
  DVD_IMPORT_IDENTITY_FILE="$tv_identity" \
  DVD_IMPORT_LOCK_FILE="$tv_case/import.lock" \
  DVD_IMPORT_TEST_TRACE="$tv_trace" \
  "$tv_case/bin/dvd-import-tv" "-Retry Show" 2099 1 1 h264 2 \
  >/dev/null 2>&1; then
  echo "The TV importer accepted a selection that differs from its atomic plan." >&2
  exit 1
fi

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
printf 'unexpected\n' >"$movie_incoming/extra.txt"
if DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$movie_helper" publish "$movie_token" "$encoded_movie" "$movie_hash" \
  >/dev/null 2>&1; then
  echo "The movie receiver accepted an unexpected incoming file." >&2
  exit 1
fi
rm "$movie_incoming/extra.txt"

mkdir "$media_root/.dvd-import-receiver.lock"
if DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$movie_helper" publish "$movie_token" "$encoded_movie" "$movie_hash" \
  >/dev/null 2>&1; then
  echo "The movie receiver ignored its serialization lock." >&2
  exit 1
fi
rmdir "$media_root/.dvd-import-receiver.lock"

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
printf 'unexpected\n' >"$episode_incoming/extra.txt"
if DVD_IMPORT_MEDIA_ROOT="$media_root" \
  "$tv_helper" publish "$episode_token" "$encoded_series" \
  "$season_number" "$encoded_stem" "$episode_hash" >/dev/null 2>&1; then
  echo "The TV receiver accepted an unexpected incoming file." >&2
  exit 1
fi
rm "$episode_incoming/extra.txt"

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

budget_root="$fixture_root/budget-media"
budget_incoming="$budget_root/.dvd-import-incoming"
budget_token=aaaaaaaaaaaaaaaa
mkdir -p "$budget_incoming/$budget_token"
dd if=/dev/zero of="$budget_incoming/$budget_token/full" bs=1024 count=2 \
  >/dev/null 2>&1
if DVD_IMPORT_MEDIA_ROOT="$budget_root" DVD_IMPORT_STAGING_LIMIT_KIB=1 \
  "$rsync_receiver" movie "$budget_token" --server -dte.LsfxCIvu \
  --no-r --delete --partial . "$budget_incoming/$budget_token/" \
  >/dev/null 2>&1; then
  echo "The rsync receiver exceeded its staging budget." >&2
  exit 1
fi
[[ ! -e "$budget_root/.dvd-import-receiver.lock" ]]

echo "DVD import checks passed."
