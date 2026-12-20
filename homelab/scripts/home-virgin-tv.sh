#!/usr/bin/env bash
set -euo pipefail

action=${1:-}
image=localhost/virgin-tv-remote:0.1.0
test_image=localhost/virgin-tv-remote:0.1.0-test
docker_context=${HOME_DOCKER_CONTEXT:-colima-homelab-k3s}
context=${HOME_KUBE_CONTEXT:-colima-homelab-k3s}

case "${action}" in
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
    bash -n scripts/home-virgin-tv.sh \
      scripts/install-home-virgin-tv-secret.sh \
      scripts/load-home-virgin-tv-image.sh \
      images/virgin-tv-remote/run-tests.sh
    bash tests/home-virgin-tv-secret.test.sh
    ;;
  validate-schedule)
    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=images/virgin-tv-remote \
      python3 -c \
      'from schedule import load_schedule; config = load_schedule("k3s/base/virgin-tv-remote/schedule.json"); print(f"Virgin TV schedule is valid: {len(config.entries)} entries in {config.timezone_name}")'
    ;;
  dry-run)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    bash scripts/apply-kustomize-overlay.sh \
      k3s/overlays/home-virgin-tv-remote \
      "${context}" \
      home \
      dry-run
    ;;
  deploy)
    export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
    bash scripts/apply-kustomize-overlay.sh \
      k3s/overlays/home-virgin-tv-remote \
      "${context}" \
      home \
      apply
    kubectl --context "${context}" --namespace virgin-tv-remote \
      rollout status deployment/virgin-tv-remote --timeout=180s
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
      --fail --silent --show-error http://127.0.0.1:30775/readyz >/dev/null
    echo "Virgin TV controller reconnected"
    ;;
  *)
    echo "Usage: $0 {lock|build|test|lint|validate-schedule|dry-run|deploy|status|restart}" >&2
    exit 2
    ;;
esac
