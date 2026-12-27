#!/usr/bin/env bash
set -euo pipefail

log_dir=/opt/homebrew/var/log/netdata
max_bytes=67108864
keep=7
launchd_label=sh.brew.netdata
launchctl_bin=${NETDATA_LAUNCHCTL_BIN:-/bin/launchctl}
ps_bin=${NETDATA_PS_BIN:-/bin/ps}

usage() {
  echo "usage: netdata-log-maintenance [--log-dir PATH] [--max-bytes BYTES] [--keep COUNT] [--launchd-label LABEL]" >&2
}

while (($# > 0)); do
  case "$1" in
    --log-dir)
      log_dir=${2:?missing value for --log-dir}
      shift 2
      ;;
    --max-bytes)
      max_bytes=${2:?missing value for --max-bytes}
      shift 2
      ;;
    --keep)
      keep=${2:?missing value for --keep}
      shift 2
      ;;
    --launchd-label)
      launchd_label=${2:?missing value for --launchd-label}
      shift 2
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

if [[ "$log_dir" != /* || "$log_dir" == "/" || ! "$max_bytes" =~ ^[1-9][0-9]*$ || ! "$keep" =~ ^[1-9][0-9]*$ ]]; then
  usage
  exit 2
fi

lock_dir="${log_dir}/.homelab-netdata-log-maintenance.lock"
lock_pid_file="${lock_dir}/pid"
if ! /bin/mkdir "$lock_dir" 2>/dev/null; then
  lock_pid=$(/bin/cat "$lock_pid_file" 2>/dev/null || true)
  if [[ "$lock_pid" =~ ^[1-9][0-9]*$ ]] \
    && /bin/kill -0 "$lock_pid" 2>/dev/null \
    && "$ps_bin" -p "$lock_pid" -o command= \
      | /usr/bin/grep -F -q 'netdata-log-maintenance'; then
    exit 0
  fi
  /bin/rm -f "$lock_pid_file"
  /bin/rmdir "$lock_dir" 2>/dev/null || {
    echo "cannot recover stale lock at ${lock_dir}" >&2
    exit 1
  }
  /bin/mkdir "$lock_dir"
fi
/usr/bin/printf '%s\n' "$$" >"$lock_pid_file"

cleanup_lock() {
  /bin/rm -f "$lock_pid_file"
  /bin/rmdir "$lock_dir" 2>/dev/null || true
}
trap cleanup_lock EXIT

timestamp=$(/bin/date -u +%Y%m%dT%H%M%SZ)
rotated_logs=()
active_logs=()

for name in access collector daemon health; do
  active_log="${log_dir}/${name}.log"
  [[ -f "$active_log" ]] || continue
  size=$(/usr/bin/stat -f %z "$active_log")
  ((size >= max_bytes)) || continue
  rotated_log="${active_log}.${timestamp}"
  /bin/mv "$active_log" "$rotated_log"
  active_logs+=("$active_log")
  rotated_logs+=("$rotated_log")
done

((${#rotated_logs[@]} > 0)) || exit 0

if ! "$launchctl_bin" kickstart -k "gui/$(/usr/bin/id -u)/${launchd_label}"; then
  for index in "${!rotated_logs[@]}"; do
    if [[ ! -e "${active_logs[$index]}" ]]; then
      /bin/mv "${rotated_logs[$index]}" "${active_logs[$index]}"
    fi
  done
  exit 1
fi

for rotated_log in "${rotated_logs[@]}"; do
  /usr/bin/gzip -f "$rotated_log"
done

for name in access collector daemon health; do
  count=0
  while IFS= read -r archive; do
    count=$((count + 1))
    if ((count > keep)); then
      /bin/rm "$archive"
    fi
  done < <(/bin/ls -1t "${log_dir}/${name}.log."*.gz 2>/dev/null || true)
done
