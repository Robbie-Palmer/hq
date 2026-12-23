#!/usr/bin/env bash

set -euo pipefail

readonly codeql_version="2.27.1"
readonly codeql_query_source="github/codeql@codeql-cli/v2.27.1"
readonly codeql_release_base="https://github.com/github/codeql-action/releases/download/codeql-bundle-v${codeql_version}"
readonly codeql_actions_queries_version="0.6.36"
readonly codeql_cpp_queries_version="1.9.0"
readonly codeql_javascript_queries_version="2.4.6"
readonly codeql_python_queries_version="1.8.11"

repo_root="$(git rev-parse --show-toplevel)"
codeql_cache_root="${CODEQL_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/hq/codeql}"
codeql_output_root="${CODEQL_OUTPUT_DIR:-${repo_root}/build/codeql}"
codeql_threads="${CODEQL_THREADS:-2}"

fail() {
  echo "CodeQL local analysis: $*" >&2
  exit 1
}

resolve_platform() {
  local operating_system architecture
  operating_system="$(uname -s)"
  architecture="$(uname -m)"

  case "${operating_system}:${architecture}" in
    Darwin:x86_64 | Darwin:arm64)
      codeql_platform="osx64"
      codeql_asset="codeql-bundle-osx64.tar.gz"
      codeql_sha256="bca7fe16689986793b8bbc75cf1e0809497b9baed7f10cde42f403eca1390c0a"
      ;;
    Linux:x86_64)
      codeql_platform="linux64"
      codeql_asset="codeql-bundle-linux64.tar.gz"
      codeql_sha256="1d380f79896ededc654c7b21fafb3360136f1aeb678ad4df4df9af3910c6b815"
      ;;
    Linux:aarch64 | Linux:arm64)
      codeql_platform="linux-arm64"
      codeql_asset="codeql-bundle-linux-arm64.tar.gz"
      codeql_sha256="5f05cc0793971e48824d00e570afe6144a27a325360b43bd823d755aed919817"
      ;;
    *)
      fail "unsupported platform ${operating_system}/${architecture}"
      ;;
  esac

  codeql_bundle_root="${codeql_cache_root}/${codeql_version}/${codeql_platform}"
  codeql_binary="${codeql_bundle_root}/codeql/codeql"
  codeql_common_cache="${codeql_cache_root}/${codeql_version}/common"
}

resolve_ram_budget() {
  local detected_memory detected_memory_kb cgroup_limit_bytes cgroup_limit_kb

  if [[ -n "${CODEQL_RAM_MB:-}" ]]; then
    case "$CODEQL_RAM_MB" in
      *[!0-9]* | '') fail "CODEQL_RAM_MB must be a positive integer" ;;
      *) ;;
    esac
    [[ "$CODEQL_RAM_MB" -gt 0 ]] || fail "CODEQL_RAM_MB must be a positive integer"
    codeql_ram_mb="$CODEQL_RAM_MB"
    return
  fi

  codeql_ram_mb=""
  case "$(uname -s)" in
    Darwin)
      detected_memory="$(sysctl -n hw.memsize 2>/dev/null || true)"
      case "$detected_memory" in
        '' | *[!0-9]*) return ;;
        *) ;;
      esac
      codeql_ram_mb=$((detected_memory / 1024 / 1024 / 2))
      ;;
    Linux)
      while read -r memory_name memory_kb _; do
        if [[ "$memory_name" = "MemAvailable:" ]]; then
          detected_memory_kb="$memory_kb"
          break
        fi
      done < /proc/meminfo
      if [[ -r /sys/fs/cgroup/memory.max ]]; then
        cgroup_limit_bytes="$(cat /sys/fs/cgroup/memory.max)"
        case "$cgroup_limit_bytes" in
          '' | *[!0-9]*) ;;
          *)
            cgroup_limit_kb=$((cgroup_limit_bytes / 1024))
            if [[ -z "$detected_memory_kb" || "$cgroup_limit_kb" -lt "$detected_memory_kb" ]]; then
              detected_memory_kb="$cgroup_limit_kb"
            fi
            ;;
        esac
      fi
      if [[ -n "$detected_memory_kb" ]]; then
        codeql_ram_mb=$((detected_memory_kb / 1024 / 2))
      fi
      ;;
    *) ;;
  esac
}

verify_sha256() {
  local archive actual_sha256
  archive="$1"

  if command -v sha256sum >/dev/null 2>&1; then
    actual_sha256="$(sha256sum "$archive" | cut -d ' ' -f 1)"
  elif command -v shasum >/dev/null 2>&1; then
    actual_sha256="$(shasum -a 256 "$archive" | cut -d ' ' -f 1)"
  else
    fail "sha256sum or shasum is required to verify the CodeQL bundle"
  fi

  if [[ "$actual_sha256" != "$codeql_sha256" ]]; then
    fail "bundle checksum mismatch for ${codeql_asset}"
  fi
}

bundle_is_valid() {
  [[ -x "$codeql_binary" ]] &&
    "$codeql_binary" version 2>/dev/null | grep -F "release ${codeql_version}." >/dev/null &&
    [[ -f "${codeql_bundle_root}/codeql/qlpacks/codeql/actions-queries/${codeql_actions_queries_version}/codeql-suites/actions-security-extended.qls" ]] &&
    [[ -f "${codeql_bundle_root}/codeql/qlpacks/codeql/cpp-queries/${codeql_cpp_queries_version}/codeql-suites/cpp-security-extended.qls" ]] &&
    [[ -f "${codeql_bundle_root}/codeql/qlpacks/codeql/javascript-queries/${codeql_javascript_queries_version}/codeql-suites/javascript-security-extended.qls" ]] &&
    [[ -f "${codeql_bundle_root}/codeql/qlpacks/codeql/python-queries/${codeql_python_queries_version}/codeql-suites/python-security-extended.qls" ]]
}

install_bundle() (
  if bundle_is_valid; then
    exit 0
  fi

  command -v curl >/dev/null 2>&1 || fail "curl is required to download the CodeQL bundle"
  command -v tar >/dev/null 2>&1 || fail "tar is required to extract the CodeQL bundle"

  local bundle_parent lock_directory wait_seconds temporary_directory archive extract_directory
  bundle_parent="$(dirname "$codeql_bundle_root")"
  lock_directory="${codeql_bundle_root}.lock"
  wait_seconds=0
  mkdir -p "$bundle_parent"

  until mkdir "$lock_directory" 2>/dev/null; do
    if bundle_is_valid; then
      exit 0
    fi
    if [[ "$wait_seconds" -ge 300 ]]; then
      fail "timed out waiting for bundle installation lock ${lock_directory}"
    fi
    sleep 1
    wait_seconds=$((wait_seconds + 1))
  done

  if bundle_is_valid; then
    rmdir "$lock_directory"
    exit 0
  fi

  temporary_directory="$(mktemp -d "${bundle_parent}/.codeql-install.XXXXXX")"
  archive="${temporary_directory}/${codeql_asset}"
  extract_directory="${temporary_directory}/extract"

  cleanup_installation() {
    rm -rf -- "$temporary_directory"
    rmdir "$lock_directory" 2>/dev/null || true
  }
  trap cleanup_installation EXIT HUP INT TERM

  if [[ -e "$codeql_bundle_root" ]]; then
    fail "invalid bundle already exists at ${codeql_bundle_root}; remove that versioned directory and retry"
  fi

  echo "Downloading pinned CodeQL bundle ${codeql_version} for ${codeql_platform}"
  curl \
    --fail \
    --location \
    --proto '=https' \
    --retry 3 \
    --show-error \
    --silent \
    --tlsv1.2 \
    --output "$archive" \
    "${codeql_release_base}/${codeql_asset}"
  verify_sha256 "$archive"

  mkdir -p "$extract_directory"
  tar -xzf "$archive" -C "$extract_directory"
  [[ -x "${extract_directory}/codeql/codeql" ]] || fail "downloaded bundle does not contain the CodeQL CLI"
  "${extract_directory}/codeql/codeql" version | grep -F "release ${codeql_version}." >/dev/null ||
    fail "downloaded bundle does not contain CodeQL ${codeql_version}"

  mv "$extract_directory" "$codeql_bundle_root"
  echo "Installed CodeQL bundle at ${codeql_bundle_root}"
)

resolve_language() {
  requested_language="$1"

  case "$requested_language" in
    actions)
      database_language="actions"
      suite_relative_path="qlpacks/codeql/actions-queries/${codeql_actions_queries_version}/codeql-suites/actions-security-extended.qls"
      sarif_category="/language:actions"
      output_name="actions"
      ;;
    c-cpp)
      database_language="c-cpp"
      suite_relative_path="qlpacks/codeql/cpp-queries/${codeql_cpp_queries_version}/codeql-suites/cpp-security-extended.qls"
      sarif_category="/language:c-cpp"
      output_name="c-cpp"
      ;;
    javascript-typescript)
      database_language="javascript-typescript"
      suite_relative_path="qlpacks/codeql/javascript-queries/${codeql_javascript_queries_version}/codeql-suites/javascript-security-extended.qls"
      sarif_category="/language:javascript-typescript"
      output_name="javascript-typescript"
      ;;
    python)
      database_language="python"
      suite_relative_path="qlpacks/codeql/python-queries/${codeql_python_queries_version}/codeql-suites/python-security-extended.qls"
      sarif_category="/language:python"
      output_name="python"
      ;;
    *)
      fail "unsupported language '${requested_language}'; expected actions, c-cpp, javascript-typescript, or python"
      ;;
  esac
}

analyze_language() (
  local requested_language="$1"
  local working_directory database_directory suite_path output_file
  local -a create_arguments analyze_arguments

  resolve_language "$requested_language"
  install_bundle

  suite_path="${codeql_bundle_root}/codeql/${suite_relative_path}"
  [[ -f "$suite_path" ]] || fail "pinned query suite is missing: ${suite_path}"

  working_directory="$(mktemp -d "${TMPDIR:-/tmp}/hq-codeql-${output_name}.XXXXXX")"
  database_directory="${working_directory}/database"
  output_file="${codeql_output_root}/${output_name}.sarif"
  trap 'rm -rf -- "$working_directory"' EXIT HUP INT TERM

  mkdir -p "$codeql_common_cache" "$codeql_output_root"
  cd "$repo_root"

  create_arguments=(
    database create "$database_directory"
    "--language=${database_language}"
    "--source-root=${repo_root}"
    "--threads=${codeql_threads}"
    "--common-caches=${codeql_common_cache}"
  )
  if [[ -n "$codeql_ram_mb" ]]; then
    create_arguments+=("--ram=${codeql_ram_mb}")
  fi

  if [[ "$database_language" = "c-cpp" ]]; then
    create_arguments+=("--command=mise run //cpp/autonomic-satellite-swarm:codeql:build")
  else
    create_arguments+=("--build-mode=none")
  fi

  echo "Creating CodeQL database for ${requested_language}"
  "$codeql_binary" "${create_arguments[@]}"

  analyze_arguments=(
    database analyze "$database_directory" "$suite_path"
    "--format=sarif-latest"
    "--output=${output_file}"
    "--sarif-category=${sarif_category}"
    "--threads=${codeql_threads}"
    "--common-caches=${codeql_common_cache}"
  )
  if [[ -n "$codeql_ram_mb" ]]; then
    analyze_arguments+=("--ram=${codeql_ram_mb}")
  fi

  echo "Running pinned security-extended queries for ${requested_language}"
  "$codeql_binary" "${analyze_arguments[@]}"
  echo "Wrote ${output_file}"
)

print_info() {
  echo "CodeQL CLI: ${codeql_version}"
  echo "Query packs: ${codeql_query_source}"
  echo "Query pack versions: actions ${codeql_actions_queries_version}, C/C++ ${codeql_cpp_queries_version}, JavaScript ${codeql_javascript_queries_version}, Python ${codeql_python_queries_version}"
  echo "Bundle asset: ${codeql_asset}"
  echo "Bundle SHA-256: ${codeql_sha256}"
  echo "Bundle path: ${codeql_bundle_root}"
  echo "SARIF output: ${codeql_output_root}"
  echo "Threads: ${codeql_threads}"
  if [[ -n "$codeql_ram_mb" ]]; then
    echo "RAM budget: ${codeql_ram_mb} MB"
  else
    echo "RAM budget: CodeQL automatic detection"
  fi
  if bundle_is_valid; then
    echo "Installed: yes"
  else
    echo "Installed: no"
  fi
}

usage() {
  echo "Usage: $0 install|info|analyze <language>|all" >&2
  exit 2
}

resolve_platform
resolve_ram_budget

case "${1:-}" in
  install)
    [[ "$#" -eq 1 ]] || usage
    install_bundle
    ;;
  info)
    [[ "$#" -eq 1 ]] || usage
    print_info
    ;;
  analyze)
    [[ "$#" -eq 2 ]] || usage
    analyze_language "$2"
    ;;
  all)
    [[ "$#" -eq 1 ]] || usage
    install_bundle
    for language in actions c-cpp javascript-typescript python; do
      analyze_language "$language"
    done
    ;;
  *)
    usage
    ;;
esac
