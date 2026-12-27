#!/bin/bash

set -uo pipefail

log_paths=()
max_bytes=""
keep_count=""
launchd_label=""
state_dir=""

usage() {
  cat <<'EOF'
Usage: launchd-log-rotate.sh --log-path PATH [--log-path PATH ...] \
  --max-bytes BYTES --keep COUNT --launchd-label LABEL --state-dir PATH
EOF
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

while (($# > 0)); do
  case "$1" in
    --log-path)
      (($# >= 2)) || fail "--log-path requires a value"
      log_paths+=("$2")
      shift 2
      ;;
    --max-bytes)
      (($# >= 2)) || fail "--max-bytes requires a value"
      max_bytes="$2"
      shift 2
      ;;
    --keep)
      (($# >= 2)) || fail "--keep requires a value"
      keep_count="$2"
      shift 2
      ;;
    --launchd-label)
      (($# >= 2)) || fail "--launchd-label requires a value"
      launchd_label="$2"
      shift 2
      ;;
    --state-dir)
      (($# >= 2)) || fail "--state-dir requires a value"
      state_dir="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

((${#log_paths[@]} > 0)) || fail "at least one --log-path is required"
[[ "$max_bytes" =~ ^[1-9][0-9]*$ ]] || fail "--max-bytes must be a positive integer"
[[ "$keep_count" =~ ^[0-9]+$ ]] || fail "--keep must be a non-negative integer"
[[ -n "$launchd_label" ]] || fail "--launchd-label must not be empty"
[[ "$state_dir" == /* && "$state_dir" != "/" ]] || fail "--state-dir must be an absolute, non-root path"
for log_path in "${log_paths[@]}"; do
  [[ "$log_path" == /* && "$log_path" != "/" ]] || fail "log paths must be absolute, non-root paths"
done

launchctl_bin="${LOG_ROTATION_LAUNCHCTL_BIN:-/bin/launchctl}"
gzip_bin="${LOG_ROTATION_GZIP_BIN:-/usr/bin/gzip}"
date_bin="${LOG_ROTATION_DATE_BIN:-/bin/date}"
stat_bin="${LOG_ROTATION_STAT_BIN:-/usr/bin/stat}"
ps_bin="${LOG_ROTATION_PS_BIN:-/bin/ps}"
mv_bin="${LOG_ROTATION_MV_BIN:-/bin/mv}"

mkdir -p "$state_dir" || fail "could not create state directory: $state_dir"
chmod 700 "$state_dir" || fail "could not secure state directory: $state_dir"

lock_dir="$state_dir/lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  lock_pid=""
  lock_started=""
  if [[ -f "$lock_dir/pid" ]]; then
    read -r lock_pid <"$lock_dir/pid" || true
  fi
  if [[ -f "$lock_dir/started" ]]; then
    IFS= read -r lock_started <"$lock_dir/started" || true
  fi
  current_started=""
  current_command=""
  if [[ "$lock_pid" =~ ^[1-9][0-9]*$ ]] && kill -0 "$lock_pid" 2>/dev/null; then
    current_started="$($ps_bin -p "$lock_pid" -o lstart= 2>/dev/null)" || true
    current_command="$($ps_bin -p "$lock_pid" -o command= 2>/dev/null)" || true
  fi
  if [[ -n "$lock_started" && "$current_started" == "$lock_started" &&
    "$current_command" == *"${0##*/}"* ]]; then
    printf 'SKIP rotation already running pid=%s\n' "$lock_pid"
    exit 0
  fi
  rm -f "$lock_dir/pid" "$lock_dir/started"
  rmdir "$lock_dir" 2>/dev/null || fail "could not recover stale lock: $lock_dir"
  mkdir "$lock_dir" || fail "could not acquire lock: $lock_dir"
fi
printf '%s\n' "$$" >"$lock_dir/pid"
owner_started="$($ps_bin -p "$$" -o lstart= 2>/dev/null)" || fail "could not identify lock owner"
[[ -n "$owner_started" ]] || fail "could not identify lock owner"
printf '%s\n' "$owner_started" >"$lock_dir/started"

rotation_committed=0
rotated_sources=()
rotated_archives=()

rollback_staged_logs() {
  rollback_failed=0
  for ((index = 0; index < ${#rotated_archives[@]}; index++)); do
    [[ -e "${rotated_archives[$index]}" ]] || continue
    if [[ ! -e "${rotated_sources[$index]}" ]]; then
      "$mv_bin" "${rotated_archives[$index]}" "${rotated_sources[$index]}" || rollback_failed=1
    else
      rollback_failed=1
    fi
  done
  ((rollback_failed == 0)) || printf 'ERROR: at least one staged log could not be restored\n' >&2
}

cleanup() {
  status=$?
  if ((status != 0 && rotation_committed == 0)); then
    rollback_staged_logs
  fi
  rm -f "$lock_dir/pid" "$lock_dir/started"
  rmdir "$lock_dir" 2>/dev/null || true
}

handle_signal() {
  exit 130
}

trap cleanup EXIT
trap handle_signal HUP INT TERM

file_size() {
  local path="$1"
  local bsd_size
  if bsd_size="$($stat_bin -f '%z' "$path" 2>/dev/null)"; then
    printf '%s\n' "$bsd_size"
    return
  fi
  "$stat_bin" -c '%s' "$path"
}

timestamp="$($date_bin -u '+%Y%m%dT%H%M%SZ')" || fail "could not determine rotation timestamp"

for log_path in "${log_paths[@]}"; do
  [[ -f "$log_path" ]] || continue
  size="$(file_size "$log_path")" || fail "could not read log size: $log_path"
  ((size >= max_bytes)) || continue

  archive_path="${log_path}.${timestamp}"
  if [[ -e "$archive_path" || -e "${archive_path}.gz" ]]; then
    archive_path="${archive_path}.$$"
  fi
  rotated_sources+=("$log_path")
  rotated_archives+=("$archive_path")
  "$mv_bin" "$log_path" "$archive_path" || fail "could not stage log for rotation: $log_path"
done

if ((${#rotated_archives[@]} > 0)); then
  service_target="gui/$(id -u)/${launchd_label}"
  if ! "$launchctl_bin" kickstart -k "$service_target"; then
    fail "could not restart launchd job: $launchd_label"
  fi
  rotation_committed=1
fi

compression_failed=0
for log_path in "${log_paths[@]}"; do
  pending_archives=("${log_path}."*)
  [[ -e "${pending_archives[0]}" ]] || continue
  for archive_path in "${pending_archives[@]}"; do
    [[ -f "$archive_path" && "$archive_path" != *.gz ]] || continue
    archive_suffix="${archive_path#"${log_path}."}"
    [[ "$archive_suffix" =~ ^[0-9]{8}T[0-9]{6}Z(\.[0-9]+)?$ ]] || continue
    if "$gzip_bin" -f "$archive_path"; then
      printf 'COMPRESS %s.gz\n' "$archive_path"
    else
      printf 'ERROR: could not compress rotated log: %s\n' "$archive_path" >&2
      compression_failed=1
    fi
  done
done

for log_path in "${log_paths[@]}"; do
  archive_candidates=("${log_path}."*)
  archives=()
  for archive_path in "${archive_candidates[@]}"; do
    [[ -f "$archive_path" ]] || continue
    archive_suffix="${archive_path#"${log_path}."}"
    archive_suffix="${archive_suffix%.gz}"
    [[ "$archive_suffix" =~ ^[0-9]{8}T[0-9]{6}Z(\.[0-9]+)?$ ]] || continue
    archives+=("$archive_path")
  done
  ((${#archives[@]} > 0)) || continue
  delete_count=$((${#archives[@]} - keep_count))
  ((delete_count > 0)) || continue
  for ((index = 0; index < delete_count; index++)); do
    rm -f "${archives[$index]}" || fail "could not remove expired archive: ${archives[$index]}"
    printf 'EXPIRE %s\n' "${archives[$index]}"
  done
done

((compression_failed == 0)) || fail "one or more rotated logs could not be compressed"
