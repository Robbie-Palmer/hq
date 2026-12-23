#!/usr/bin/env bash

set -euo pipefail

fail() {
  echo "Personal Finance sign-off: $*" >&2
  exit 1
}

detect_parallel_jobs() {
  local cpu_count memory_mb cpu_jobs memory_jobs cgroup_mb

  cpu_count="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 1)"
  memory_mb=""
  if [[ "$(uname -s)" = "Darwin" ]]; then
    memory_mb="$(($(sysctl -n hw.memsize) / 1024 / 1024))"
  elif [[ -r /proc/meminfo ]]; then
    memory_mb="$(awk '/MemAvailable:/ { print int($2 / 1024); exit }' /proc/meminfo)"
    if [[ -r /sys/fs/cgroup/memory.max && -r /sys/fs/cgroup/memory.current ]]; then
      cgroup_mb="$(remaining_memory_mb "$(< /sys/fs/cgroup/memory.max)" "$(< /sys/fs/cgroup/memory.current)")"
      if [[ -n "$cgroup_mb" && ( -z "$memory_mb" || "$cgroup_mb" -lt "$memory_mb" ) ]]; then
        memory_mb="$cgroup_mb"
      fi
    fi
  fi

  cpu_jobs="$cpu_count"
  if [[ "$cpu_jobs" -gt 16 ]]; then
    cpu_jobs=16
  fi

  memory_jobs="$cpu_jobs"
  if [[ -n "$memory_mb" ]]; then
    # Vitest and TypeScript tasks create their own worker pools. Reserve enough
    # memory per top-level task to avoid starving subprocess-based tests.
    memory_jobs=$((memory_mb / 4096))
    if [[ "$memory_jobs" -lt 1 ]]; then
      memory_jobs=1
    fi
  fi

  if [[ "$memory_jobs" -lt "$cpu_jobs" ]]; then
    echo "$memory_jobs"
  else
    echo "$cpu_jobs"
  fi
}

remaining_memory_mb() {
  local limit="$1" used="$2"
  if [[ "$limit" =~ ^[0-9]+$ && "$used" =~ ^[0-9]+$ ]]; then
    echo "$((limit > used ? (limit - used) / 1048576 : 0))"
  fi
}

if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi

mode="${1:-}"
case "$mode" in
  quick | full) ;;
  *) fail "expected quick or full" ;;
esac

parallel_jobs="${FINANCE_SIGNOFF_JOBS:-$(detect_parallel_jobs)}"
case "$parallel_jobs" in
  '' | *[!0-9]*) fail "FINANCE_SIGNOFF_JOBS must be a positive integer" ;;
  *) ;;
esac
if [[ "$parallel_jobs" -lt 1 ]]; then
  fail "FINANCE_SIGNOFF_JOBS must be a positive integer"
fi

tasks=(
  "//ui:finance:test"
  "//ui:finance:build"
  "//:finance:check"
  "//packages/personal-finance-contracts:check"
  "//workers/personal-finance-api:check"
)
sequential_tasks=()

if [[ "$mode" = "full" ]]; then
  tasks+=("//:finance:test:fuzz")
  if [[ -n "${TEST_DATABASE_URL:-}" ]]; then
    # Both integration suites clean shared tables. Keep them isolated in time
    # when the caller opts into one externally managed test database.
    sequential_tasks=(
      "//packages/personal-finance-data:check"
      "//workers/personal-finance-api:test:integration"
    )
  else
    tasks+=(
      "//packages/personal-finance-data:check"
      "//workers/personal-finance-api:test:integration"
    )
  fi
fi

mise_arguments=(run --jobs "$parallel_jobs")
for task_index in "${!tasks[@]}"; do
  if [[ "$task_index" -gt 0 ]]; then
    mise_arguments+=(:::)
  fi
  mise_arguments+=("${tasks[$task_index]}")
done

echo "Running ${mode} Personal Finance sign-off with ${parallel_jobs} parallel mise jobs"
if [[ "${#sequential_tasks[@]}" -eq 0 ]]; then
  exec mise "${mise_arguments[@]}"
fi

mise "${mise_arguments[@]}"
for task in "${sequential_tasks[@]}"; do
  echo "Running ${task} sequentially against TEST_DATABASE_URL"
  mise run --jobs "$parallel_jobs" "$task"
done
