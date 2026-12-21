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
  find images/virgin-tv-remote -type f -print \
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
    "    newTag: ${tag}" \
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
      --output-file images/virgin-tv-remote/requirements.txt \
      images/virgin-tv-remote/requirements.in
    uv pip compile \
      --generate-hashes \
      --no-emit-index-url \
      --only-binary :all: \
      --python-platform aarch64-manylinux_2_28 \
      --python-version 3.13 \
      --output-file images/virgin-tv-remote/requirements-test.txt \
      images/virgin-tv-remote/requirements-test.in
    ;;
  build)
    docker --context "${docker_context}" build \
      --platform linux/arm64 \
      --pull=false \
      --target runtime \
      --tag "${image}" \
      images/virgin-tv-remote
    ;;
  test)
    docker --context "${docker_context}" build \
      --platform linux/arm64 \
      --pull=false \
      --target test \
      --tag "${test_image}" \
      images/virgin-tv-remote
    docker --context "${docker_context}" run --rm "${test_image}"
    ;;
  lint)
    uvx --no-build --from ruff==0.17.3 ruff check images/virgin-tv-remote
    uvx --no-build --from ruff==0.17.3 ruff format --check images/virgin-tv-remote
    node --check images/virgin-tv-remote/app.js
    node --test images/virgin-tv-remote/tests/test_app_js.mjs
    for script in \
      scripts/home-virgin-tv.sh \
      scripts/install-home-virgin-tv-secret.sh \
      scripts/load-home-virgin-tv-image.sh \
      hosts/mac-mini/virgin-tv-remote/scripts/install-tunnel.sh \
      hosts/mac-mini/virgin-tv-remote/scripts/port-forward.sh \
      images/virgin-tv-remote/run-tests.sh; do
      bash -n "${script}"
    done
    plutil -lint \
      hosts/mac-mini/virgin-tv-remote/launchd/homelab.virgin-tv-tunnel.plist
    bash tests/home-virgin-tv-secret.test.sh
    bash tests/home-virgin-tv-tunnel.test.sh
    ;;
  validate-schedule)
    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=images/virgin-tv-remote \
      python3 -c \
      'from schedule import load_schedule; config = load_schedule("k3s/base/virgin-tv-remote/schedule.json"); print(f"Virgin TV schedule is valid: {len(config.entries)} entries in {config.timezone_name}")'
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
      "    newTag: ${tag}" \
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
      | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"connected": d["connected"], "devices": [{"name": x["name"], "model": x["model"], "state": x["state"], "channel": x["channel_name"]} for x in d["devices"]], "schedule": d["schedule"]}, indent=2))'
    ;;
  restart)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    kubectl --context "${context}" --namespace virgin-tv-remote \
      rollout restart deployment/virgin-tv-remote
    kubectl --context "${context}" --namespace virgin-tv-remote \
      rollout status deployment/virgin-tv-remote --timeout=180s
    curl --retry 10 --retry-delay 2 --retry-connrefused \
      --fail --silent --show-error http://127.0.0.1:30775/api/state \
      | python3 -c 'import json,sys; source=json.load(sys.stdin).get("credential_source"); source == "volume" or sys.exit(f"expected volume credential, found {source}")'
    echo "Virgin TV controller reconnected with its volume-backed credential"
    ;;
  *)
    echo "Usage: $0 {image-ref|lock|build|test|lint|validate-schedule|render|dry-run|deploy|status|restart}" >&2
    exit 2
    ;;
esac
