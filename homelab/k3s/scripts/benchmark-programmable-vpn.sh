#!/usr/bin/env bash
set -euo pipefail

export KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"
CONTEXT="${HOME_KUBE_CONTEXT:-colima-homelab-k3s}"
NAMESPACE="${MEDIA_NAMESPACE:-media}"
PROVIDER="${VPN_BENCHMARK_PROVIDER:-proton}"
DURATION_SECONDS="${VPN_BENCHMARK_DURATION_SECONDS:-1800}"
INTERVAL_SECONDS="${VPN_BENCHMARK_INTERVAL_SECONDS:-10}"
OUTPUT="${VPN_BENCHMARK_OUTPUT:-$PWD/vpn-benchmark-${PROVIDER}-$(date +%Y%m%dT%H%M%S).csv}"

if [[ ! "$DURATION_SECONDS" =~ ^[0-9]+$ || ! "$INTERVAL_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "duration and interval must be whole seconds" >&2
  exit 2
fi
if ((DURATION_SECONDS < INTERVAL_SECONDS || INTERVAL_SECONDS < 1)); then
  echo "duration must be at least one positive interval" >&2
  exit 2
fi
case "$PROVIDER" in
  hotspot|proton) ;;
  *) echo "provider must be hotspot or proton" >&2; exit 2 ;;
esac

KUBECTL=(kubectl --context "$CONTEXT" --namespace "$NAMESPACE")
pod="$("${KUBECTL[@]}" get pod \
  --selector app.kubernetes.io/name=qbittorrent \
  --field-selector status.phase=Running \
  --output jsonpath='{.items[0].metadata.name}')"
node="$("${KUBECTL[@]}" get pod "$pod" --output jsonpath='{.spec.nodeName}')"
[[ -n "$pod" && -n "$node" ]] || { echo "qBittorrent pod is not running" >&2; exit 1; }

ENV_FILE="${MEDIA_ENV_FILE:-$HOME/.local/share/homelab/k3s/media/.env}"
[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE" >&2; exit 1; }
password="$(sed -n 's/^QBITTORRENT_PASSWORD=//p' "$ENV_FILE" | tail -1)"
[[ -n "$password" ]] || { echo "QBITTORRENT_PASSWORD missing in $ENV_FILE" >&2; exit 1; }
cookie_jar="$(mktemp)"
trap 'rm -f "$cookie_jar"' EXIT
login_response="$(curl -fsS --max-time 10 --cookie-jar "$cookie_jar" \
  --data-urlencode username=admin \
  --data-urlencode "password=$password" \
  http://127.0.0.1:8080/api/v2/auth/login)"
[[ "$login_response" == "Ok." ]] || { echo "qBittorrent login failed" >&2; exit 1; }

printf '%s\n' 'timestamp,provider,qbittorrent_download_bytes_per_second,pod_cpu_nanocores,pod_memory_working_set_bytes,colima_cpu_percent,colima_rss_kib,hotspot_cpu_percent,hotspot_rss_kib' >"$OUTPUT"
end=$((SECONDS + DURATION_SECONDS))
while ((SECONDS < end)); do
  timestamp="$(date -u +%FT%TZ)"
  transfer="$(curl -fsS --max-time 10 --cookie "$cookie_jar" \
    http://127.0.0.1:8080/api/v2/transfer/info)"
  download_speed="$(jq -er '.dl_info_speed | numbers' <<<"$transfer")"
  stats="$(kubectl --context "$CONTEXT" get --raw "/api/v1/nodes/${node}/proxy/stats/summary")"
  pod_stats="$(jq -c --arg namespace "$NAMESPACE" --arg pod "$pod" \
    '.pods[] | select(.podRef.namespace == $namespace and .podRef.name == $pod)' <<<"$stats")"
  pod_cpu="$(jq -r '.cpu.usageNanoCores // 0' <<<"$pod_stats")"
  pod_memory="$(jq -r '.memory.workingSetBytes // 0' <<<"$pod_stats")"

  colima="$(ps -axo pcpu=,rss=,command= | awk '/[c]olima-homelab-k3s/{cpu += $1; rss += $2} END {printf "%.1f,%d", cpu, rss}')"
  hotspot="$(ps -axo pcpu=,rss=,command= | awk '/[H]otspot Shield/{cpu += $1; rss += $2} END {printf "%.1f,%d", cpu, rss}')"
  printf '%s,%s,%s,%s,%s,%s,%s\n' \
    "$timestamp" "$PROVIDER" "$download_speed" "$pod_cpu" "$pod_memory" \
    "$colima" "$hotspot" >>"$OUTPUT"
  sleep "$INTERVAL_SECONDS"
done

echo "Benchmark samples written to $OUTPUT"
