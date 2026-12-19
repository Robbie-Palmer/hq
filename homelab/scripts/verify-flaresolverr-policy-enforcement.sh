#!/usr/bin/env bash
set -euo pipefail

context=${1:?Kubernetes context is required}
namespace=media
image=ghcr.io/flaresolverr/flaresolverr:v3.5.2
server=flaresolverr-policy-server
control=flaresolverr-policy-control
isolated=flaresolverr-policy-isolated

cleanup() {
  kubectl --context "${context}" --namespace "${namespace}" delete pod \
    "${server}" "${control}" "${isolated}" \
    --ignore-not-found --grace-period=0 --force >/dev/null
}
trap cleanup EXIT
cleanup

kubectl --context "${context}" --namespace "${namespace}" run "${server}" \
  --image="${image}" \
  --labels="homelab.dev/policy-probe=server" \
  --restart=Never \
  --command -- python -m http.server 8080
kubectl --context "${context}" --namespace "${namespace}" wait \
  --for=condition=Ready "pod/${server}" --timeout=60s
target=$(kubectl --context "${context}" --namespace "${namespace}" get "pod/${server}" \
  --output=jsonpath='{.status.podIP}')
probe=(python -c 'import socket, sys; socket.create_connection((sys.argv[1], 8080), 5).close()' "${target}")
wait_for_block=(python -c '
import socket
import sys
import time

deadline = time.monotonic() + 60
while time.monotonic() < deadline:
    try:
        with socket.create_connection((sys.argv[1], 8080), 5):
            pass
    except OSError:
        raise SystemExit(0)
    time.sleep(2)
raise SystemExit("FlareSolverr egress policy did not become active within 60 seconds")
' "${target}")

kubectl --context "${context}" --namespace "${namespace}" run "${control}" \
  --image="${image}" \
  --labels="homelab.dev/policy-probe=control" \
  --restart=Never \
  --attach \
  --rm \
  --command -- "${probe[@]}"

if ! kubectl --context "${context}" --namespace "${namespace}" run "${isolated}" \
  --image="${image}" \
  --labels="app.kubernetes.io/name=flaresolverr,homelab.dev/policy-probe=isolated" \
  --restart=Never \
  --attach \
  --rm \
  --command -- "${wait_for_block[@]}"; then
  echo "FlareSolverr egress policy enforcement could not be confirmed" >&2
  exit 1
fi

kubectl --context "${context}" --namespace "${namespace}" run "${control}" \
  --image="${image}" \
  --labels="homelab.dev/policy-probe=control" \
  --restart=Never \
  --attach \
  --rm \
  --command -- "${probe[@]}"

echo "FlareSolverr egress policy enforcement verified"
