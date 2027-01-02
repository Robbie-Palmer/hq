#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
push_script=${script_dir}/../scripts/push-t3-image.sh
test_dir=$(mktemp -d)
trap 'rm -rf -- "${test_dir}"' EXIT

mkdir -p "${test_dir}/bin"
docker_log=${test_dir}/docker.log
cat >"${test_dir}/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf '%s\n' "$*" >>"${DOCKER_LOG}"
if [[ ${1:-} == manifest && ${2:-} == inspect ]]; then
  case ${MOCK_DOCKER_MODE:?} in
    existing) exit 0 ;;
    missing)
      echo 'manifest unknown' >&2
      exit 1
      ;;
    unavailable)
      echo 'unauthorized' >&2
      exit 1
      ;;
    unrelated-not-found)
      echo 'credential helper not found' >&2
      exit 1
      ;;
  esac
fi
[[ ${1:-} == push ]]
EOF
chmod +x "${test_dir}/bin/docker"

export DOCKER_LOG=${docker_log}
export PATH=${test_dir}/bin:${PATH}
image=ghcr.io/robbie-palmer/t3-code:test-tag

MOCK_DOCKER_MODE=missing "${push_script}" "${image}"
grep -Fx "push ${image}" "${docker_log}" >/dev/null

: >"${docker_log}"
if MOCK_DOCKER_MODE=existing "${push_script}" "${image}"; then
  echo "the publisher overwrote an existing tag" >&2
  exit 1
fi
if grep -F 'push ' "${docker_log}" >/dev/null; then
  echo "the publisher pushed an existing tag" >&2
  exit 1
fi

: >"${docker_log}"
if MOCK_DOCKER_MODE=unavailable "${push_script}" "${image}"; then
  echo "the publisher treated a registry failure as an unused tag" >&2
  exit 1
fi
if grep -F 'push ' "${docker_log}" >/dev/null; then
  echo "the publisher pushed without proving tag availability" >&2
  exit 1
fi

: >"${docker_log}"
if MOCK_DOCKER_MODE=unrelated-not-found "${push_script}" "${image}"; then
  echo "the publisher treated unrelated not-found text as an unused tag" >&2
  exit 1
fi
if grep -F 'push ' "${docker_log}" >/dev/null; then
  echo "the publisher pushed after an unrelated not-found error" >&2
  exit 1
fi

if MOCK_DOCKER_MODE=missing "${push_script}" 'docker.io/example/t3-code:test'; then
  echo "the publisher accepted an image outside the approved GHCR package" >&2
  exit 1
fi

echo "t3-code immutable publication tests passed"
