#!/usr/bin/env bash
set -euo pipefail

action=${1:-}
docker_context=${HOME_DOCKER_CONTEXT:-colima-homelab-k3s}
context=${HOME_KUBE_CONTEXT:-colima-homelab-k3s}

image_tag() {
  if [[ -n ${VIRGIN_TV_IMAGE_TAG:-} ]]; then
    printf '%s\n' "${VIRGIN_TV_IMAGE_TAG}"
    return
  fi
  find services/virgin-tv-remote -type f -print \
    | LC_ALL=C sort \
    | while IFS= read -r source; do shasum -a 256 "${source}"; done \
    | shasum -a 256 \
    | cut -c1-12
}

tag=$(image_tag)
if [[ ! ${tag} =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  echo "Invalid Virgin TV image tag: ${tag}" >&2
  exit 2
fi
image="localhost/virgin-tv-remote:${tag}"
test_image="localhost/virgin-tv-remote:${tag}-test"

apply_overlay() {
  local mode=$1
  local render_dir
  render_dir=$(mktemp -d k3s/overlays/.virgin-tv-render.XXXXXX)
  printf '%s\n' \
    'apiVersion: kustomize.config.k8s.io/v1beta1' \
    'kind: Kustomization' \
    'resources:' \
    '  - ../home-virgin-tv-remote' \
    'images:' \
    '  - name: localhost/virgin-tv-remote' \
    "    newTag: '${tag}'" \
    >"${render_dir}/kustomization.yaml"
  if ! bash scripts/apply-kustomize-overlay.sh \
    "${render_dir}" \
    "${context}" \
    home \
    "${mode}"; then
    rm -rf -- "${render_dir}"
    return 1
  fi
  rm -rf -- "${render_dir}"
}

case "${action}" in
  image-ref)
    printf '%s\n' "${image}"
    ;;
  lock)
    uv pip compile \
      --generate-hashes \
      --no-emit-index-url \
      --only-binary :all: \
      --python-platform aarch64-manylinux_2_28 \
      --python-version 3.13 \
      --output-file services/virgin-tv-remote/requirements.txt \
      services/virgin-tv-remote/requirements.in
    uv pip compile \
      --generate-hashes \
      --no-emit-index-url \
      --only-binary :all: \
      --python-platform aarch64-manylinux_2_28 \
      --python-version 3.13 \
      --output-file services/virgin-tv-remote/requirements-test.txt \
      services/virgin-tv-remote/requirements-test.in
    ;;
  build)
    docker --context "${docker_context}" build \
      --platform linux/arm64 \
      --pull=false \
      --target runtime \
      --tag "${image}" \
      services/virgin-tv-remote
    ;;
  test)
    docker --context "${docker_context}" build \
      --platform linux/arm64 \
      --pull=false \
      --target test \
      --tag "${test_image}" \
      services/virgin-tv-remote
    docker --context "${docker_context}" run --rm "${test_image}"
    ;;
  lint)
    uvx --no-build --from ruff==0.17.3 ruff check services/virgin-tv-remote
    uvx --no-build --from ruff==0.17.3 ruff format --check services/virgin-tv-remote
    MYPYPATH=services/virgin-tv-remote uv run --python 3.13 --no-build --no-project \
      --with mypy==2.4.1 \
      --with lghorizon==0.12.8 \
      --with playwright==1.62.0 \
      --with pydantic==2.13.5 \
      --with pydantic-settings==2.15.0 \
      --with pytest==9.2.0 \
      mypy --strict --ignore-missing-imports \
      services/virgin-tv-remote/app.py \
      services/virgin-tv-remote/schedule.py \
      services/virgin-tv-remote/settings.py \
      services/virgin-tv-remote/token_store.py \
      services/virgin-tv-remote/tests/test_app.py \
      scripts/recover_virgin_tv_session.py \
      scripts/validate_virgin_tv_schedule.py
    uvx --no-build --from ruff==0.17.3 ruff check \
      scripts/recover_virgin_tv_session.py \
      tests/test_recover_virgin_tv_session.py \
      scripts/validate_virgin_tv_schedule.py
    uvx --no-build --from ruff==0.17.3 ruff format --check \
      scripts/recover_virgin_tv_session.py \
      tests/test_recover_virgin_tv_session.py \
      scripts/validate_virgin_tv_schedule.py
    recovery_coverage_file=$(mktemp "${TMPDIR:-/tmp}/virgin-tv-recovery-coverage.XXXXXX")
    trap 'rm -f -- "${recovery_coverage_file}"' EXIT
    COVERAGE_FILE="${recovery_coverage_file}" PYTHONPATH=scripts \
      uv run --no-build --no-project \
      --with fire==0.7.1 \
      --with playwright==1.62.0 \
      --with pydantic==2.13.5 \
      --with pytest==9.2.0 \
      --with pytest-cov==7.0.0 \
      pytest tests/test_recover_virgin_tv_session.py \
      --cov=recover_virgin_tv_session \
      --cov-config=tests/coverage-recovery.ini \
      --cov-report=term-missing \
      --cov-fail-under=80
    rm -f -- "${recovery_coverage_file}"
    trap - EXIT
    node --check services/virgin-tv-remote/app.js
    node --test services/virgin-tv-remote/tests/test_app_js.mjs
    for script in \
      scripts/home-virgin-tv.sh \
      scripts/install-home-virgin-tv-secret.sh \
      scripts/load-home-virgin-tv-image.sh \
      scripts/recover-home-virgin-tv-session.sh \
      scripts/store-home-virgin-tv-credentials.sh \
      hosts/mac-mini/virgin-tv-remote/scripts/install-tunnel.sh \
      hosts/mac-mini/virgin-tv-remote/scripts/port-forward.sh \
      services/virgin-tv-remote/run-tests.sh \
      tests/home-virgin-tv-session-recovery.test.sh \
      tests/home-virgin-tv-credentials.test.sh \
      tests/home-virgin-tv-script.test.sh; do
      bash -n "${script}"
    done
    if [[ $(uname -s) == Darwin ]]; then
      plutil -lint \
        hosts/mac-mini/virgin-tv-remote/launchd/homelab.virgin-tv-tunnel.plist
    fi
    bash tests/home-virgin-tv-secret.test.sh
    bash tests/home-virgin-tv-credentials.test.sh
    bash tests/home-virgin-tv-session-recovery.test.sh
    bash tests/home-virgin-tv-script.test.sh
    if [[ $(uname -s) == Darwin ]]; then
      bash tests/home-virgin-tv-tunnel.test.sh
    fi
    ;;
  validate-schedule)
    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=services/virgin-tv-remote \
      uv run --no-build --script scripts/validate_virgin_tv_schedule.py
    ;;
  dry-run)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    apply_overlay dry-run
    ;;
  render)
    render_dir=$(mktemp -d k3s/overlays/.virgin-tv-render.XXXXXX)
    trap 'rm -rf -- "${render_dir}"' EXIT
    printf '%s\n' \
      'apiVersion: kustomize.config.k8s.io/v1beta1' \
      'kind: Kustomization' \
      'resources:' \
      '  - ../home-virgin-tv-remote' \
      'images:' \
      '  - name: localhost/virgin-tv-remote' \
      "    newTag: '${tag}'" \
      >"${render_dir}/kustomization.yaml"
    kubectl kustomize "${render_dir}"
    ;;
  deploy)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    docker --context "${docker_context}" image inspect "${image}" >/dev/null
    apply_overlay apply
    kubectl --context "${context}" --namespace virgin-tv-remote \
      rollout status deployment/virgin-tv-remote --timeout=180s
    bash hosts/mac-mini/virgin-tv-remote/scripts/install-tunnel.sh
    curl --retry 10 --retry-delay 2 --retry-connrefused \
      --fail --silent --show-error http://127.0.0.1:30775/readyz >/dev/null
    bash hosts/mac-mini/tailscale-serve/scripts/re-apply.sh
    ;;
  status)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    kubectl --context "${context}" --namespace virgin-tv-remote \
      get deployment,pods,service,persistentvolumeclaim
    curl --fail --silent --show-error http://127.0.0.1:30775/api/state \
      | jq '{
          connected,
          devices: [.devices[] | {
            name,
            model,
            state,
            channel: .channel_name
          }],
          schedule
        }'
    ;;
  restart)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    kubectl --context "${context}" --namespace virgin-tv-remote \
      rollout restart deployment/virgin-tv-remote
    kubectl --context "${context}" --namespace virgin-tv-remote \
      rollout status deployment/virgin-tv-remote --timeout=180s
    credential_source=$(curl --retry 10 --retry-delay 2 --retry-connrefused \
      --fail --silent --show-error http://127.0.0.1:30775/api/state \
      | jq --exit-status --raw-output '
          if .credential_source == "volume" or .credential_source == "seed" then
            .credential_source
          else
            error("unexpected credential source: \(.credential_source)")
          end
        ')
    echo "Virgin TV controller reconnected with its ${credential_source} credential"
    ;;
  verify-volume-credential)
    curl --retry 10 --retry-delay 2 --retry-connrefused \
      --fail --silent --show-error http://127.0.0.1:30775/api/state \
      | jq --exit-status '
          if .credential_source == "volume" then
            true
          else
            error("expected volume credential, found \(.credential_source)")
          end
        ' >/dev/null
    echo "Virgin TV controller is using its volume-backed credential"
    ;;
  *)
    echo "Usage: $0 {image-ref|lock|build|test|lint|validate-schedule|render|dry-run|deploy|status|restart|verify-volume-credential}" >&2
    exit 2
    ;;
esac
