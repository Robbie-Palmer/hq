#!/usr/bin/env bash
set -euo pipefail

target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

source "${script_dir}/vector-development-ssh.sh"
vector_development_prepare_ssh "${target}"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required to verify Vector's advertised service endpoints" >&2
  exit 1
fi

ssh "${VECTOR_DEVELOPMENT_SSH_OPTIONS[@]}" "${target}" 'bash -se' <<'REMOTE'
set -euo pipefail
trap 'status=$?
  printf "Vector health check failed at remote line %s: %s\n" "$LINENO" "$BASH_COMMAND" >&2
  exit "$status"' ERR
test "$(hostname)" = vector-development
test "$(id -u robbie)" = 1000
test "$(id -u gaming)" = 1001
test "$(id -u t3code)" = 2000
operator_bin=/etc/profiles/per-user/robbie/bin
test -x "$operator_bin/proton-agent"
test -x "$operator_bin/proton-bridge-session"
if [[ -f /home/robbie/.local/share/homelab/mail-bridge/enabled ]]; then
  systemctl is-active --quiet vector-proton-bridge
fi
runuser -u robbie -- "$operator_bin/pass-cli" agent access grant --help >/dev/null
runuser -u robbie -- "$operator_bin/pass-cli" run --help >/dev/null
runuser -u robbie -- "$operator_bin/protonmail-bridge" --version
test -x "$operator_bin/protonmail-bridge-gui"
test "$(id -nG gaming | tr ' ' '\n' | sort)" = "$(printf '%s\n' gamemode gaming video)"
test "$(passwd --status gaming | awk '{ print $2 }')" = L
test ! -s /home/gaming/.ssh/authorized_keys
findmnt --noheadings --output OPTIONS / | tr ',' '\n' | grep -Fx prjquota >/dev/null
findmnt --noheadings --output SOURCE / | grep -Fx /dev/mapper/vector-development-root >/dev/null
test "$(cryptsetup luksUUID /dev/disk/by-partlabel/disk-root-root)" = 526bbc1a-bafd-45df-92c7-c668dd3ffde4
test "$(cryptsetup luksDump --dump-json-metadata /dev/disk/by-partlabel/disk-root-root | jq '.keyslots | length')" -ge 2
test -s /etc/secrets/initrd/vector-development_ssh_host_ed25519_key
test "$(stat -c %a /etc/secrets/initrd/vector-development_ssh_host_ed25519_key)" = 600
test -f /etc/secrets/atticd.env
test ! -L /etc/secrets/atticd.env
test "$(stat -c %U:%G /etc/secrets/atticd.env)" = root:root
test "$(stat -c %a /etc/secrets/atticd.env)" = 600
test -L /lib64/ld-linux-x86-64.so.2
readlink -f /lib64/ld-linux-x86-64.so.2 | grep -F /nix/store/ >/dev/null
ethtool enp58s0 | grep -Eq '^[[:space:]]*Supports Wake-on:.*g'
ethtool enp58s0 | grep -Eq '^[[:space:]]*Wake-on: g$'
test "$(nmcli -g GENERAL.CONNECTION device show enp58s0)" = vector-development-wired
test "$(nmcli -g ipv4.route-metric connection show vector-development-wired)" = 100
ip -4 route show default dev enp58s0 | grep -Eq 'metric 100([[:space:]]|$)'
nmcli -g GENERAL.STATE device show wlo1 | grep -Fx '100 (connected)'
ip -4 route show default dev wlo1 | grep -Eq 'metric 600([[:space:]]|$)'
awk '$1 == "/dev/zram0" { found = 1 } END { if (!found) exit 1 }' /proc/swaps
systemctl is-active --quiet display-manager.service
systemctl is-active --quiet NetworkManager.service
systemctl is-active --quiet tailscaled.service
systemctl is-active --quiet k3s.service
systemctl is-active --quiet apparmor.service
systemctl is-active --quiet atticd.service
systemctl is-active --quiet vector-development-romm-data-layout.service
systemctl is-active --quiet vector-development-romm-project-quota.service
systemctl is-active --quiet vector-development-power-profile.service
systemctl is-active --quiet vector-development-quiet-profile.service
systemctl is-active --quiet vector-development-fan-curve.service
systemctl is-active --quiet vector-development-thermal-monitor.service
test -x /sbin/apparmor_parser
test -x /run/current-system/sw/bin/azahar
test -x /run/current-system/sw/bin/cemu
test -x /run/current-system/sw/bin/dolphin-emu
test -x /run/current-system/sw/bin/gamemoderun
test -x /run/current-system/sw/bin/igir
test -x /run/current-system/sw/bin/ludusavi
test -x /run/current-system/sw/bin/mangohud
test -x /run/current-system/sw/bin/chdman
test -x /run/current-system/sw/bin/ppsspp
test -x /run/current-system/sw/bin/rpcs3
test -x /run/current-system/sw/bin/retroarch
ps1_bios=/home/gaming/.config/retroarch/system/ps1_rom.bin
ps1_options='/home/gaming/.config/retroarch/config/Beetle PSX/Beetle PSX.opt'
if [[ -e ${ps1_bios} || -e ${ps1_options} ]]; then
  printf '%s  %s\n' \
    ab05d7bed4980fe1ddde6828b10b4968ab63d3f75dee3ef1deda16391ec29fb5 \
    "${ps1_bios}" \
    | sha256sum -c -
  grep -Fx 'beetle_psx_override_bios = "ps1_rom"' "${ps1_options}" >/dev/null
else
  echo "PS1 emulation is not provisioned; skipping firmware-specific health checks"
fi
test -x /run/current-system/sw/bin/steam
test -x /run/current-system/sw/bin/steam-rom-manager
test -x /run/current-system/sw/bin/xenia-canary
test -x /run/current-system/sw/bin/xenia-canary-proton
test -x /run/current-system/sw/bin/gamescope
test -r /etc/apparmor.d/tunables/global
display_manager_prestart=$(
  systemctl show display-manager.service -p ExecStartPre --value \
    | sed -n 's/^{ path=\([^ ;]*\).*/\1/p'
)
test -x "${display_manager_prestart}"
grep -F 'set-session gnome' "${display_manager_prestart}" >/dev/null
grep -Fx 'AutomaticLoginEnable=true' /etc/gdm/custom.conf >/dev/null
grep -Fx 'AutomaticLogin=gaming' /etc/gdm/custom.conf >/dev/null
gaming_display_unit=$(readlink -f /etc/systemd/user/vector-gaming-display.service)
test -r "${gaming_display_unit}"
grep -Fx 'ConditionUser=gaming' "${gaming_display_unit}" >/dev/null
grep -F 'ExecStart=' "${gaming_display_unit}" | grep -F 'vector-development-gaming-display' >/dev/null
test -L /etc/systemd/user/graphical-session.target.wants/vector-gaming-display.service
steam_rom_library_unit=$(readlink -f /etc/systemd/user/steam-rom-library.service)
test -r "${steam_rom_library_unit}"
grep -Fx 'ConditionUser=gaming' "${steam_rom_library_unit}" >/dev/null
grep -F 'ExecStart=' "${steam_rom_library_unit}" \
  | grep -F 'vector-development-steam-rom-library' >/dev/null
test -L /etc/systemd/user/graphical-session.target.wants/steam-rom-library.service
steam_big_picture_unit=$(readlink -f /etc/systemd/user/steam-big-picture.service)
test -r "${steam_big_picture_unit}"
grep -Fx 'ConditionUser=gaming' "${steam_big_picture_unit}" >/dev/null
grep -F 'ExecStart=' "${steam_big_picture_unit}" | grep -F 'steam -gamepadui' >/dev/null
test -L /etc/systemd/user/graphical-session.target.wants/steam-big-picture.service
ludusavi_unit=$(readlink -f /etc/systemd/user/ludusavi-save-backup.service)
test -r "${ludusavi_unit}"
grep -Fx 'ConditionUser=gaming' "${ludusavi_unit}" >/dev/null
grep -F 'ExecStart=' "${ludusavi_unit}" | grep -F 'ludusavi backup' >/dev/null
test -L /etc/systemd/user/timers.target.wants/ludusavi-save-backup.timer
grep -Fx 't3-code-agent-browser (unconfined)' /sys/kernel/security/apparmor/profiles >/dev/null
test "$(powerprofilesctl get)" = power-saver
test "$(cat /sys/devices/platform/msi-ec/fan_mode)" = advanced
test "$(cat /sys/devices/platform/msi-ec/shift_mode)" = eco
vector-development-fan-curve check >/dev/null
curl --fail --silent --show-error \
  http://127.0.0.1:8080/homelab/nix-cache-info \
  | grep -Fx 'StoreDir: /nix/store' >/dev/null
test -f /root/.config/attic/config.toml
test ! -L /root/.config/attic/config.toml
test "$(stat -c %U:%G /root/.config/attic/config.toml)" = root:root
test "$(stat -c %a /root/.config/attic/config.toml)" = 600
if grep -F 'token-file = ' /root/.config/attic/config.toml >/dev/null; then
  test -f /root/.config/attic/vector.token
  test ! -L /root/.config/attic/vector.token
  test "$(stat -c %U:%G /root/.config/attic/vector.token)" = root:root
  test "$(stat -c %a /root/.config/attic/vector.token)" = 600
fi
XDG_CONFIG_HOME=/root/.config attic cache info vector:homelab 2>&1 \
  | grep -F 'Public Key: homelab:3R+xNnNwYwQydO6lruvsqTcbF59LBu1pJAmiXZKuSBs=' >/dev/null
test -s /var/lib/vector-development-thermal-monitor/status.json
test -s /var/lib/vector-development-thermal-monitor/history.jsonl
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader \
  | grep -F 'NVIDIA GeForce RTX 4080 Laptop GPU' >/dev/null
test "$(cat /sys/module/nvidia_drm/parameters/modeset)" = Y
containerd_config=/var/lib/rancher/k3s/agent/etc/containerd/config.toml
nvidia_runtime=$(
  sed -n 's/^[[:space:]]*BinaryName = "\([^"]*\/nvidia-container-runtime\)"/\1/p' \
    "${containerd_config}" \
    | head -n 1
)
test -n "${nvidia_runtime}"
test -x "${nvidia_runtime}"
k3s kubectl get node vector-development --output=json \
  | jq -e '
      (.status.conditions | any(.type == "Ready" and .status == "True"))
      and .metadata.labels["homelab.dev/location"] == "home"
      and .metadata.labels["homelab.dev/capability"] == "agent-workspace"
      and .metadata.labels["homelab.dev/accelerator"] == "nvidia"
    ' >/dev/null
if k3s kubectl --namespace kube-system get daemonset nvidia-device-plugin-daemonset >/dev/null 2>&1; then
  k3s kubectl --namespace kube-system rollout status \
    daemonset/nvidia-device-plugin-daemonset --timeout=120s
  gpu_allocatable=
  for _ in $(seq 1 30); do
    gpu_allocatable=$(
      k3s kubectl get node vector-development \
        --output=jsonpath='{.status.allocatable.nvidia\.com/gpu}'
    )
    [[ ${gpu_allocatable} == 1 ]] && break
    sleep 2
  done
  test "${gpu_allocatable}" = 1
fi
if k3s kubectl --namespace gpu-telemetry get daemonset dcgm-exporter >/dev/null 2>&1; then
  k3s kubectl --namespace gpu-telemetry rollout status \
    daemonset/dcgm-exporter --timeout=180s
  systemctl is-active --quiet netdata.service
  systemctl is-active --quiet vector-development-dcgm-proxy.service
  systemctl is-active --quiet vector-development-gpu-health.timer
  systemctl is-active --quiet opentelemetry-collector.service
  systemctl start vector-development-gpu-health.service
  curl --fail --silent --show-error http://127.0.0.1:13133/ >/dev/null
  dcgm_metrics_url=http://127.0.0.1:19400/api/v1/namespaces/gpu-telemetry/services/http:dcgm-exporter:9400/proxy/metrics
  dcgm_metrics=
  for _ in $(seq 1 30); do
    dcgm_metrics=$(curl --fail --silent --show-error "${dcgm_metrics_url}" || true)
    grep -q '^DCGM_FI_DEV_GPU_UTIL{' <<<"${dcgm_metrics}" && break
    sleep 2
  done
  grep -q '^DCGM_FI_DEV_GPU_UTIL{' <<<"${dcgm_metrics}"
  collector_metrics=
  for _ in $(seq 1 30); do
    collector_metrics=$(curl --fail --silent --show-error http://127.0.0.1:8888/metrics || true)
    awk '
      /^otelcol_exporter_sent_metric_points(_total)?\{/ && /exporter="otlp\/netdata"/ && $2 > 0 { found = 1 }
      END { exit !found }
    ' <<<"${collector_metrics}" && break
    sleep 2
  done
  awk '
    /^otelcol_exporter_sent_metric_points(_total)?\{/ && /exporter="otlp\/netdata"/ && $2 > 0 { found = 1 }
    END { exit !found }
  ' <<<"${collector_metrics}"
  test "$(k3s kubectl auth can-i create jobs.batch \
    --as=system:serviceaccount:t3-code:t3-code \
    --namespace=gpu-benchmarks)" = yes
  test "$(k3s kubectl auth can-i create pods \
    --as=system:serviceaccount:t3-code:t3-code \
    --namespace=gpu-benchmarks)" = no
  test "$(k3s kubectl auth can-i create jobs.batch \
    --as=system:serviceaccount:t3-code:t3-code \
    --namespace=default)" = no
fi
if k3s kubectl --namespace gaming get deployment romm >/dev/null 2>&1; then
  k3s kubectl --namespace gaming rollout status statefulset/romm-db --timeout=180s
  k3s kubectl --namespace gaming rollout status deployment/romm --timeout=180s
  k3s kubectl --namespace gaming get secret romm-runtime --output=json \
    | jq -e '
        .data as $data
        | ["ROMM_AUTH_SECRET_KEY", "ROMM_DB_PASSWORD", "ROMM_DB_ROOT_PASSWORD"]
        | all(.[]; (($data[.] // "") | @base64d | length) >= 32)
      ' >/dev/null
  curl --fail --silent --show-error http://10.43.80.80:8080/ >/dev/null
fi
if k3s kubectl --namespace t3-code get deployment t3-code >/dev/null 2>&1; then
  k3s kubectl --namespace t3-code rollout status deployment/t3-code --timeout=180s
  pod=$(k3s kubectl --namespace t3-code get pod \
    --selector=app.kubernetes.io/name=t3-code \
    --field-selector=status.phase=Running \
    --output=jsonpath='{.items[0].metadata.name}')
  test -n "${pod}"
  test -z "$(k3s kubectl --namespace t3-code get deployment t3-code \
    --output=jsonpath='{.spec.template.spec.containers[?(@.name=="t3-code")].resources.limits.nvidia\.com/gpu}')"
  k3s kubectl --namespace t3-code exec "${pod}" --container t3-code -- \
    cat /proc/self/attr/current \
    | grep -Fx 't3-code-agent-browser (unconfined)' >/dev/null
  k3s kubectl --namespace t3-code exec "${pod}" --container t3-code -- sh -ec '
    browser_data=$(mktemp -d /tmp/chromium-health.XXXXXX)
    trap '\''rm -rf -- "$browser_data"'\'' EXIT
    timeout 30s chromium \
      --headless \
      --disable-dev-shm-usage \
      --disable-gpu \
      --no-first-run \
      --user-data-dir="$browser_data" \
      --dump-dom about:blank \
      | grep -F "<html"
  ' >/dev/null
  k3s kubectl --namespace t3-code get secret t3-code-posthog-read --output=json \
    | jq -e '
        .data as $data
        | ["POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID", "POSTHOG_QUERY_HOST"]
        | all(.[]; (($data[.] // "") | @base64d | length) > 0)
      ' >/dev/null
  k3s kubectl --namespace t3-code exec "${pod}" --container t3-code -- \
    posthog-query homepage-vitals >/dev/null
  curl --fail --silent --show-error http://127.0.0.1:30773/ >/dev/null
fi
smoke_run_id="health-$(date +%s)"
KUBECONFIG=/etc/rancher/k3s/k3s.yaml \
  vector-gpu-benchmark smoke "${smoke_run_id}"
echo "desktop, couch gaming and saves, the RomM catalog, shared Nix cache, encrypted remote boot, sandboxed browser, PostHog read access, exclusive GPU Jobs, NVIDIA telemetry, Tailscale, and the independent K3s server are healthy"
REMOTE

curl --connect-timeout 3 --max-time 10 --fail --silent --show-error \
  https://vector-development.tailaa0e46.ts.net:8443/homelab/nix-cache-info \
  | grep -Fx 'StoreDir: /nix/store' >/dev/null
curl --connect-timeout 3 --max-time 10 --fail --silent --show-error \
  https://vector-development.tailaa0e46.ts.net:8080/ >/dev/null
