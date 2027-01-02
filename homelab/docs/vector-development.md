# Vector development workstation

This is the installation and commissioning runbook for `vector-development`,
the MSI Vector GP68HX described by
[ADR 025](/projects/homelab/adrs/025-graphical-nixos-development-workstation).
It installs NixOS 26.05, GNOME, Brave, T3 Code, Tailscale, and an independent
single-node K3s development plane.

[ADR 028](../../ui/content/projects/homelab/adrs/028-guarded-msi-ec-fan-control.mdx)
records why this host uses the out-of-tree `msi-ec` module and a guarded EC
write for its idle fan curve.

## Storage layout

The internal drive is a 1 TB WD PC SN560 NVMe SSD. Linux reports 953.9 GiB.
The installer creates a 1 GiB EFI system partition and an encrypted LUKS2/ext4
root filesystem on the remaining space.

T3 Code state lives under `/srv/vector-development/t3-code` with a 500 GiB
project quota. Rebuildable caches live under
`/srv/vector-development/t3-code-cache` with a 250 GiB project quota.
Attic stores the shared Nix binary cache under `/srv/vector-development/attic`
with its own 100 GiB project quota. The declared project quotas leave about
100 GiB unallocated before optional services. RomM may use 20 GiB of that
headroom for its metadata and database, leaving about 80 GiB for the local Nix
store, filesystem overhead, and other host data. Attic data is rebuildable and
excluded from the workstation backup set.

## Shared Nix cache

[ADR 030](../../ui/content/projects/homelab/adrs/030-disposable-attic-shared-nix-cache.mdx)
introduced Attic as a disposable optimization rather than an artifact store.
[ADR 036](../../ui/content/projects/homelab/adrs/036-bound-vector-attic-failure-domain.mdx)
bounds its storage and isolates its failures from K3s and existing tailnet
routes.
[ADR 031](../../ui/content/projects/homelab/adrs/031-demand-driven-nix-cache-distribution.mdx)
keeps distribution demand-driven instead of mirroring whole Nix stores.

Vector runs the stable Nixpkgs Attic server with SQLite and local chunk
storage. The server listens on loopback; Tailscale Serve publishes it only to
the tailnet at `https://vector-development.tailaa0e46.ts.net:8443/`. The
`homelab` cache allows unauthenticated reads from tailnet clients, while pushes
require a cache-scoped token. Attic expires paths after three months without
access, and the filesystem quota caps the service at 100 GiB. Attic's data
layout and quota units are prerequisites for Attic alone, so a cache-specific
provisioning failure does not block K3s.

Install the server's JWT signing secret before the first rebuild, then create
the cache after the service starts:

```bash
mise run //homelab:vector-attic-secret-install
VECTOR_DEVELOPMENT_SKIP_HEALTH=1 mise run //homelab:vector-rebuild
mise run //homelab:vector-attic-initialize
mise run //homelab:vector-health
```

The secret installer preserves a valid existing secret. The initializer uses
a ten-minute administration token to make the cache public and rotates a
one-year, cache-scoped writer token in root's Attic configuration on every
run.

The cache's public signing key is committed in the Vector and
`remote-development` lifecycle settings. Clients make one connection attempt,
stop waiting after three seconds, and fall back to local builds when Vector is
asleep. The health task checks the advertised tailnet URL from the invoking
client as well as the loopback service on Vector. A new client can
consume the cache through `homelab.hostLifecycle.binaryCaches`. To give a
machine push access, generate a dedicated token on Vector, then store it in a
mode-0600 token file on that client without putting it in shell history or a
process argument:

```bash
sudo atticd-atticadm make-token \
  --sub "$MACHINE_NAME" \
  --validity 1y \
  --pull homelab \
  --push homelab
read -r -s ATTIC_TOKEN
attic_config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/attic"
install -d -m 0700 "$attic_config_dir"
umask 077
printf '%s\n' "$ATTIC_TOKEN" >"$attic_config_dir/vector.token"
unset ATTIC_TOKEN
cat >"$attic_config_dir/config.toml" <<EOF
[servers.vector]
endpoint = "https://vector-development.tailaa0e46.ts.net:8443/"
token-file = "$attic_config_dir/vector.token"
EOF
chmod 0600 "$attic_config_dir/config.toml"
attic push vector:homelab ./result
```

Treat writer tokens as secrets. The endpoint and public signing key are safe
to commit; JWTs and the server's token-signing secret are not. If the Attic
database is discarded, recreate the cache and update the committed public key
before clients trust its replacement.

## Preflight

Confirm the Restic archive in Backblaze can still be listed and restored. From
the controlling Mac or laptop, check the configuration and rendered workload:

```bash
mise run //homelab:nix-flake-check
mise run //homelab:vector-build
mise run //homelab:k3s-render-vector >/dev/null
```

Boot a current official NixOS graphical installer with Secure Boot disabled.
Use wired Ethernet when practical. In the live environment, enable SSH with a
public key held by the controlling machine:

```bash
sudo -i
install -d -m 700 /root/.ssh
curl --fail --location https://github.com/robbie-palmer.keys \
  | install -m 600 /dev/stdin /root/.ssh/authorized_keys
systemctl start sshd
ip -brief address
```

Confirm the downloaded key list contains a key available on the controlling
machine.

## Install

Set the live installer's address. The task checks the NixOS live environment
and the NVMe EUI, model, serial, and size. It requires the disk serial to be
typed before erasing the disk and prompts twice for the LUKS passphrase. Read
the installer's Ed25519 host-key fingerprint on its local console before the
first connection.

```bash
export VECTOR_DEVELOPMENT_TARGET=root@192.0.2.10
export VECTOR_DEVELOPMENT_HOST_KEY_SHA256=SHA256:verified-console-fingerprint
export VECTOR_DEVELOPMENT_INSTALL=WIPE
mise run //homelab:vector-install
```

The matched disk must be:

```text
/dev/disk/by-id/nvme-eui.e8238fa6bf530001001b448b4a0a7d9e
WD PC SN560 SDDPNQE-1T00-1032
serial 23304R801651
```

Enter the LUKS passphrase locally after the reboot. Then set the GNOME and sudo
password over the authenticated SSH connection:

```bash
export VECTOR_DEVELOPMENT_TARGET=root@vector-development.local
mise run //homelab:vector-password
```

Create household accounts in GNOME Settings as standard users.

## Commission Tailscale and K3s

Define `tag:vector-development` in the Tailscale policy and grant the intended
identities access to SSH, HTTPS, and the Kubernetes API. Enrol the host and
fetch its kubeconfig:

```bash
export VECTOR_DEVELOPMENT_TARGET=root@vector-development.local
mise run //homelab:vector-tailscale-enrol
mise run //homelab:vector-kubeconfig
```

Create `homelab/prd_vector_development` in Doppler with the runtime values used
by `homelab/prd_remote_development` and a distinct random 32-byte
`AGENT_AUTH_ENCRYPTION_KEY`. The preview and Work Graph service-token scopes
reuse `personal-site/dev_agent` and `work-graph/prd_work_graph`.

Apply account foundation to create `personal-site/dev_agent_observability`.
Add `POSTHOG_PROJECT_ID`, set `POSTHOG_QUERY_HOST` to
`https://eu.posthog.com`, and add `POSTHOG_PERSONAL_API_KEY`. Create the key in
PostHog account settings, restrict it to this project, and grant only
`query:read` and `tracing:read`. Project secret API keys do not currently
support these scopes. Never use the administrative `POSTHOG_API_KEY` from
`personal-site/dev_infra` here.
Enter each value through Doppler's hidden interactive prompt:

```bash
doppler secrets set POSTHOG_PROJECT_ID \
  --project personal-site \
  --config dev_agent_observability \
  --visibility unmasked
doppler secrets set POSTHOG_QUERY_HOST \
  --project personal-site \
  --config dev_agent_observability \
  --visibility unmasked
doppler secrets set POSTHOG_PERSONAL_API_KEY \
  --project personal-site \
  --config dev_agent_observability \
  --visibility masked
```

Install the Doppler operator, deploy the workload, and run the host and GPU
acceptance checks:

```bash
mise run //homelab:doppler-operator-install-vector
mise run //homelab:k3s-dry-run-vector
mise run //homelab:k3s-deploy-vector
mise run //homelab:vector-health
```

The health check covers GNOME, encrypted storage, zram, the host NVIDIA driver,
the K3s NVIDIA runtime, GPU advertisement and allocation, the T3 rollout, and
the local HTTP endpoint. It also waits for DCGM Exporter, proves that the host
OpenTelemetry Collector has sent GPU metric points to Netdata, checks the
benchmark RBAC boundary, and runs the seven-day homepage Web Vitals query
through PostHog without printing the API key or query result.

Inside T3 Code, run `posthog-query homepage-vitals` for the homepage FCP, LCP,
INP, and CLS p75 values from the last seven days. Pipe a custom read-only query
to `posthog-query hogql`, or run `posthog-query apm-services` to list services
visible through PostHog tracing.

## GPU telemetry

NixOS owns the NVIDIA driver and container toolkit. The Vector overlay owns the
NVIDIA device plugin and a standalone DCGM Exporter DaemonSet. This keeps the
driver, runtime, device plugin, and telemetry ownership explicit.

The exporter image uses an immutable digest. Its reviewed counter list covers
utilization, framebuffer memory, clocks, clock-throttle reasons, temperature,
power, energy, PCIe retries, XID errors, and row remapping. The container runs
under the restricted Pod Security Standard with a read-only mount of the
kubelet pod-resources directory. That socket supplies the `pod`, `namespace`,
and `container` labels on metrics while a GPU workload is running. The exporter
and device plugin both use NVIDIA GPU UUIDs for this mapping.

The host OpenTelemetry Collector scrapes the ClusterIP Service through a
loopback-only K3s API proxy. It adds the `vector-development` cluster and
environment attributes, then exports metrics over OTLP to the local Netdata
agent. Netdata retains seven days and binds its dashboard to loopback. Use an
SSH forward when the dashboard is needed:

```bash
ssh -L 19999:127.0.0.1:19999 root@vector-development.tailaa0e46.ts.net
```

Open `http://127.0.0.1:19999` locally. NVIDIA documents the standalone
deployment and pod attribution in the
[DCGM Exporter installation guide](https://docs.nvidia.com/datacenter/dcgm/latest/gpu-telemetry/dcgm-exporter.html).

A 15-second host collector turns the DCGM and Kubelet signals into Netdata
health alarms. It reports a missing device plugin or metrics stream, loss of
allocatable GPU capacity, XID errors, thermal throttling, hardware power-brake
events, high temperature, and framebuffer pressure. Ordinary software power
capping remains a charted signal because Vector deliberately runs an eco power
profile.

## Bounded GPU benchmark Jobs

The permanent T3 Code controller does not reserve or receive the GPU. T3 Code
manages Jobs in `gpu-benchmarks`, and those Jobs receive exclusive access to
the device. Its Role permits Job create, read,
watch, and delete operations plus pod inspection and log reads. Benchmark pods
run under an inert service account, while the T3 launcher uses a short-lived,
namespace-scoped token.

The namespace applies the restricted Pod Security Standard and isolates
benchmark network traffic. A validating admission policy accepts the fixed
benchmark contract: the NVIDIA runtime, the Vector node, one container, one
GPU, a non-root security context, bounded CPU and memory, a digest-pinned image,
and a 1 GiB `emptyDir` mounted at `/tmp`. Jobs run once for at most 30 minutes
and expire within one hour.

Bundle benchmark inputs in the image. The launcher accepts digest-pinned images
under `nvcr.io/nvidia`, `docker.io/nvidia`, or `ghcr.io/robbie-palmer`. From a
Vector T3 Code session, run it from this repository:

```bash
mise run //homelab:vector-gpu-benchmark -- create smoke-001 \
  nvcr.io/nvidia/example@sha256:<64-hex-digest> -- --benchmark-argument
mise run //homelab:vector-gpu-benchmark -- status smoke-001
mise run //homelab:vector-gpu-benchmark -- logs smoke-001
mise run //homelab:vector-gpu-benchmark -- delete smoke-001
```

The Pathologize image pins NVIDIA's minimal CUDA runtime by digest, PyTorch,
torchvision, CuPy, NVML bindings, and the optional nvImageCodec JPEG and JPEG
2000 extensions. It bundles the SHA-256-verified public CPTAC DICOM fixture and
its provenance manifests. Build and check it, then import it directly into
Vector's K3s containerd. The import task prints the immutable local reference
accepted by the benchmark launcher:

```bash
mise run //ml-pipelines/pathologize-tiling-benchmark:gpu-image-build-check
mise run //homelab:pathologize-gpu-image-load-local
```

Run the experiment with the resolved manifest digest. Its JSON log compares
CPU/OpenJPEG decode plus pinned transfer with nvImageCodec device decode while
feeding a deterministic, locally initialized ResNet-18. It records cold and
steady-state queueing, preprocessing, forward, backward, overlap, throughput,
host CPU, GPU memory, and transfer bytes. It downloads no model weights. The
CPU decode and viewer path remain unchanged:

```bash
mise run //homelab:vector-gpu-benchmark -- create pathologize-loader-001 \
  ghcr.io/robbie-palmer/pathologize-gpu-benchmark@sha256:<64-hex-digest>
mise run //homelab:vector-gpu-benchmark -- logs pathologize-loader-001
```

The launcher limits this Job to eight CPU cores. The published model-loader
measurements used a 20-core quota, and device decoding consumed up to about 17
cores, so results from this launcher command are not directly comparable with
the report.

Docker and K3s use separate image stores. From Vector's T3 workspace,
`pathologize-gpu-image-load-local` streams the bench image to a Unix socket
owned by the host. The importer accepts the workspace UID, one upload at a
time, and at most 16 GiB of archive data. It accepts Docker OCI exports of
`ghcr.io/robbie-palmer/pathologize-gpu-benchmark:0.2.0` and
`ghcr.io/robbie-palmer/pathologize-dicom-inference-pilot:vector`. To send a
saved inference pilot image, set `PATHOLOGIZE_VECTOR_INFERENCE_ARCHIVE` to the
path of the archive when invoking the same task. The host checks the node
identity and verifies the digest alias in containerd and the CRI. It writes the
reference to stdout. Import errors are recorded in the host journal for
`vector-pathologize-image-import@*.service`. K3s unpacks new layers when
the first Job starts, so time that separately from inference.

Activate the NixOS socket before applying the Vector overlay. To disable the
importer, stop `vector-pathologize-image-import.socket` on the host. For imports
from another machine, `pathologize-gpu-image-load-vector` uses the existing
guarded root SSH path. For shared or CI runs, the optional
`//ml-pipelines/pathologize-tiling-benchmark:gpu-image-push` task publishes to
GHCR with a `write:packages` credential. Local imports use the same
repository-qualified OCI name for admission and require no registry connection.

Use a unique run ID for each Job. The launcher writes the same run ID to the
Job and pod under `gpu-benchmark.homelab.dev/run-id`. DCGM emits the generated
pod name, namespace, and container name from the kubelet pod-resources socket,
so the run can be matched to GPU samples. Benchmark output must go to stdout or
stderr; `/tmp` is deleted with the pod.

Run the pinned CUDA vector-add smoke test after GPU stack changes. The command
waits for a successful kernel execution, prints the result, and deletes its
Job:

```bash
mise run //homelab:vector-gpu-benchmark -- smoke
```

`vector-health` runs the same smoke test after checking the driver, runtime,
device plugin, and telemetry pipeline.

For an unprivileged Nsight Systems trace, use an approved image that contains
both `nsys` and the target application:

```bash
mise run //homelab:vector-gpu-benchmark -- profile trace-001 \
  ghcr.io/robbie-palmer/example@sha256:<64-hex-digest> -- \
  python train.py
mise run //homelab:vector-gpu-benchmark -- logs trace-001
```

The launcher disables CPU sampling, fixes the CUDA, NVTX, and OS-runtime trace
set, and prints statistics to the Job log. It does not grant performance-counter
access or `CAP_SYS_ADMIN` to T3 Code workloads.

Run the administrator-only DCGM level-1 diagnostic after driver upgrades or
when an XID or CUDA smoke failure needs hardware evidence:

```bash
mise run //homelab:vector-gpu-diagnostic
```

That task runs the digest-pinned DCGM image over SSH with no network or host
mounts. The temporary container alone receives `CAP_SYS_ADMIN`, and Docker
removes it when the diagnostic exits.

## Agent GitHub and Doppler access

The current Doppler plan does not include
[service accounts](https://docs.doppler.com/docs/service-accounts) or custom
roles. Vector therefore uses four write-enabled
[service tokens](https://docs.doppler.com/docs/service-tokens), each bound by
Doppler to one config: `ai-review/dev`, `homelab/dev`, `personal-site/dev`, or
`work-graph/dev`. A checked-in wrapper selects the matching token from an
explicit `--project`, `-p`, or `DOPPLER_PROJECT` value. It rejects every other
project. The workload receives no personal or CLI token and cannot reach
staging, production, operations configs, or Doppler administration APIs.

Account foundation owns the existing `homelab/prd_vector_development` delivery
config, but generated service-token values remain outside Terraform state. The
guarded installer creates and rotates the four service tokens through the
authenticated controller. Separately create a fine-grained GitHub token limited
to `Robbie-Palmer/hq`, with repository contents, pull requests, workflows,
Deployments read/write, and the read permissions needed for checks. Do not
paste it into chat or a shell argument.

The severe-vulnerability sidecar uses a different fine-grained token. Grant it
read-only repository metadata, Dependabot alerts, pull requests, checks, and
commit statuses. Do not grant repository contents or any write permission. The
installer rejects the token unless every required read succeeds and GitHub
forbids inert write probes for each required permission family.

Wait until the Vector server has no active T3 work, then run the guarded
interactive installer from the controller:

```bash
mise run //homelab:vector-agent-auth-install
mise run //homelab:vector-vulnerability-controller-credential-install
mise run //homelab:vector-agent-auth-health
```

The agent installer refuses to continue while T3 has active work. It accepts
the write-enabled GitHub credential without echoing it, creates four
config-scoped Doppler tokens, and uploads all five credentials plus a revision
marker to
`homelab/prd_vector_development` in one request. It waits through the configured
Doppler sync interval for the managed Secret and a replacement `t3-code`
Deployment pod to load that revision, then configures Git to use GitHub CLI as
its credential helper. The health task performs a dry-run Git push and a
temporary write-and-delete probe in all four development configs without
printing secret names or values. It also checks the image-installed
`work-graph` command against the production API using credentials injected via
a separate read-only Doppler token. Agent sessions inherit that ready-to-use
command and do not need a personal Doppler login. The installer revokes the
previous four service tokens only after those checks pass.

The vulnerability-controller installer has the same idle guard. It uploads only
the read-only controller token and its revision marker, waits for Doppler to
replace the pod, then proves the token can read controller inputs but cannot
write repository contents, pull requests, checks, commit statuses, or
Dependabot alerts. The general agent health check reports an absent controller
token without failing so the installer remains usable during first
commissioning and recovery.

## Proton INBOX counts

The T3 workspace can request total and unread counts through
`/run/vector-inbox-signal/status.sock`. The host owns the socket and keeps
Bridge on loopback. Once the operator provisions host-encrypted systemd
credentials, the whole workspace can request counts across operator logouts
and reboots. Follow the
[Inbox Signal runbook](../../docs/runbooks/inbox-signal-proton-status.md)
to activate the host socket before deploying the overlay and to control
when the workspace can read counts.

## Connect and operate

On the Mac mini, install the **Reconnect to Vector** Spotlight launcher with:

```bash
mise run //homelab:ansible-configure-t3-vector-reconnect
```

The role builds and installs the launcher in `~/Applications` using the macOS
Command Line Tools. When you run it, the launcher uses your existing Tailscale
SSH access to create a fresh one-time pairing link and opens it in T3 Code.
Approve the pairing prompt in T3 Code. The direct session renews automatically
while T3 Code can reach Vector. Use the launcher when re-pairing is needed.

The T3 Code desktop application appears in GNOME. Create a pairing URL inside
the running pod with `t3 pair`. The command prints the pod address; replace only
that origin with `https://vector-development.tailaa0e46.ts.net` before opening
the URL on another tailnet client. Keep the fragment containing the one-time
token unchanged.

Brave runs directly on the host. GNOME applications send print jobs to the
`canon-mg3100` queue served by CUPS on
`raspberrypi.tailaa0e46.ts.net`.

## Couch gaming and emulation

GDM automatically signs the restricted `gaming` account into GNOME. A user
service selects the known Sony TV as the only display at 1920x1080 and 60 Hz,
selects its NVIDIA HDMI audio output, and starts Steam in its controller
interface on the NVIDIA GPU. If the TV is absent, GNOME retains its automatic
display layout and Steam opens on the laptop. Idle blanking and screen locking
are disabled only for this dedicated account.

Sign into Steam manually on first launch, complete Steam Guard, and let Steam
remember its own login token. Do not put a Steam password or Steam Guard secret
in Nix or Doppler. The `gaming` account has a locked password, no sudo, SSH
keys, development credentials, or network-administration access. Its groups
grant only GameMode and GPU access.

Embedded Gamescope remains disabled for the full Steam session because its
NVIDIA DRM backend corrupts repainted portions of Big Picture on this machine.
Gamescope remains installed for individual games. Steam also includes 32-bit
graphics support, GE-Proton, Protontricks, GameMode, and MangoHud. A demanding
game can use this launch option:

```text
gamemoderun mangohud %command%
```

Steam ROM Manager scans `~/ROMs` before Steam starts. It adds each supported
dump as a controller-accessible Steam tile, downloads available artwork, and
groups entries by console. It keeps regional N64 variants out of Steam,
separates labelled Donkey Kong 64 modifications, and presents the two Metal
Gear Solid: The Twin Snakes discs distinctly without changing filenames used
for save lookup.

The installed emulator families are:

| Systems | Emulator |
| --- | --- |
| Nintendo 64 | Mupen64Plus through RetroArch |
| PlayStation | Beetle PSX through RetroArch with RPCS3's PS3-derived PS1 BIOS |
| PlayStation 2 | Play! through RetroArch with high-level emulation |
| Dreamcast | Flycast through RetroArch |
| Nintendo DS | melonDS DS through RetroArch |
| Nintendo 3DS | Azahar |
| GameCube and Wii | Dolphin |
| Wii U | Cemu |
| PlayStation Portable | PPSSPP |
| PlayStation 3 | RPCS3 |
| Xbox 360 | Xenia Canary's Windows build through GE-Proton and UMU |

The couch library omits Saturn and original Xbox because their practical Linux
emulators require proprietary console firmware. PlayStation 2 uses high-level
emulation, with lower compatibility than a firmware-backed emulator. RPCS3
uses Sony's published PS3 firmware. Beetle PSX reuses the region-free
`ps1_rom.bin` installed with that firmware instead of requiring a separate
retail PlayStation BIOS. Nintendo 3DS dumps must be decrypted before copying
them to Vector.

Install the PS3 firmware in RPCS3 before the first PlayStation or PlayStation 3
launch. Download `PS3UPDAT.PUP` from [Sony's PS3 system software
page](https://www.playstation.com/en-us/support/hardware/ps3/system-software/),
open RPCS3 in the `gaming` desktop session, choose **File → Install Firmware**,
select the downloaded file, and let installation finish. The
`ps1-emulation-config` user service accepts only the pinned `ps1_rom.bin`
checksum, copies that file into RetroArch's system directory, installs the
Beetle PSX options, and migrates missing PCSX-ReARMed memory cards without
overwriting Beetle saves.

If the gaming session started before firmware installation, exit any running
game, close RPCS3, and retry the dependent services from a terminal in that
session. Steam must be stopped while its generated shortcut database changes:

```bash
systemctl --user stop steam-big-picture.service
systemctl --user restart ps1-emulation-config.service
systemctl --user restart steam-rom-library.service
systemctl --user start steam-big-picture.service
```

`systemctl --user status ps1-emulation-config.service` reports a missing BIOS
or an unexpected checksum. Reinstall the current Sony PS3 firmware in RPCS3
before retrying; do not bypass the checksum check or substitute a downloaded
retail PlayStation BIOS.

The primary couch controller is an 8BitDo Ultimate 2 Wireless Controller using
its 2.4 GHz receiver in DInput mode. Hold B while powering it on to choose that
mode. The host grabs the physical controller and exposes the stable virtual
`Vector 8BitDo Couch Controller`; emulator profiles target that device. Rumble
is deliberately omitted because forwarding it through the remapper can stall
input and leave a direction held.

L4 toggles fast-forward across RetroArch, Dolphin, Azahar, PPSSPP, RPCS3, Cemu,
and Xenia. RetroArch, Azahar, PPSSPP, Cemu, and Xenia use a 2x target, while
Dolphin and RPCS3 disable their frame limit and may run at a game-dependent
speed. RetroArch retains View + L and Dolphin retains
View + Y as fallback fast-forward chords. View + Menu exits RetroArch and
Dolphin. Home is consumed by the remapper and emits Alt + Tab, switching
directly between an emulator and Steam. R4 stops the active Steam game
supervisor and returns to the library. The L4 and R4 events are consumed
instead of also reaching the game as face buttons.

The `emulator-save-backup` user timer creates a compressed archive daily under
`~/SaveBackups/automatic` and keeps thirty days. It skips backups while an
emulator is running. Coverage includes RetroArch, Dolphin, Azahar, PPSSPP,
RPCS3, Cemu, Xenia, sidecar saves beside ROMs, and RPCS3's local trophy
database. RPCN does not synchronize trophies to a web profile. Ludusavi makes
a separate daily backup of Steam and Proton saves under
`~/SaveBackups/ludusavi`.

RetroAchievements authentication remains in private emulator configuration,
not Git or Doppler. Exchange the account password for a login token and run
`vector-development-configure-retroachievements` as `gaming`, providing the
username and token on separate input lines. The helper configures RetroArch,
Dolphin, and PPSSPP without retaining the password. Softcore achievements stay
enabled so save states continue to work.

RPCN provides RPCS3's online-network account. RetroAchievements is a separate
service. The recoverable RPCN login lives in the `Agent access` vault in
Proton Pass as `RPCN`. Its fields are `username`, `password` and a hidden
custom field named `token` for the activation token. Run this from an
[enrolled operator machine](../README.md#enrol-a-pass-agent).

```bash
mise run //homelab:vector-rpcn-configure
```

The launcher records the reason for the read. The installer derives
RPCS3's one-way password locally and sends the username, derived value
and activation token over verified tailnet SSH. The resulting
`/home/gaming/.config/rpcs3/rpcn.yml` belongs to `gaming` with mode
`0600` and continues to work offline. The gaming account receives
neither the raw password nor the Pass agent token.

The system supplies no games, console firmware, encryption keys, or
copyrighted BIOS images. It only copies the checksum-verified PS1 BIOS from a
firmware installation performed by the operator. Put dumps from hardware and
media you own in the matching folder below `~/ROMs`; the next gaming login
refreshes Steam. `igir`, 7-Zip, and `chdman` are installed for staging,
verification, and lossless disc compression.

The 10 TB media drive remains attached to the Mac mini. Keep Vector's playable
set locally so couch gaming does not depend on the Mac or network. An external
NVMe SSD is suitable for a larger local Steam or ROM library after adding a
stable ext4 mount by filesystem UUID; keep Proton prefixes off exFAT.

## RomM game catalog

[ADR 033](../../ui/content/projects/homelab/adrs/033-tailnet-romm-game-catalog.mdx)
keeps browsing separate from launching. RomM and MariaDB run in Vector's K3s
plane, while Steam remains the couch launcher. The catalog mounts
`/home/gaming/ROMs` read-only and cannot rename, delete, or download into the
playable library.

RomM's database, artwork, configuration, and cache use
`/srv/vector-development/romm`, which has an independent 20 GiB project quota.
The already-bound Kubernetes claims retain their historical metadata: 100 GiB
for state and 10 TiB for the library. Those values neither provision nor expand
the local paths. The project quota enforces the state limit, and the library
claim exposes only Vector's existing `/home/gaming/ROMs` path through a
read-only container mount. It does not claim the Mac mini's 10 TB media drive
as local storage. Failure of the RomM layout or quota unit does not block K3s,
Steam, emulators, or Attic.

The service has the fixed cluster-only address `10.43.80.80:8080`. Tailscale
Serve publishes it only to the tailnet at:

```text
https://vector-development.tailaa0e46.ts.net:8080
```

There is no NodePort, public ingress, or LAN listener. RomM's own account login
remains enabled as a second boundary. The first visit presents RomM's setup
wizard and creates the local administrator.

RomM uses only generated credentials from the independent `gaming/prd`
Doppler scope. The operator copies the three explicitly allowlisted values into
the `gaming` namespace; it does not expose the broader Vector host or agent
runtime secret scopes. Bootstrap and deploy it with:

```bash
mise run //homelab:vector-gaming-secrets-bootstrap
mise run //homelab:doppler-operator-install-vector
mise run //homelab:vector-rebuild
mise run //homelab:k3s-deploy-vector
mise run //homelab:vector-health
```

The generated database and application secrets are recoverable from Doppler.
The local administrator and catalog metadata live in the retained RomM volume;
if that volume is deliberately discarded, run the setup wizard again and
rescan the read-only library. Emulator saves and Steam shortcuts are unaffected.
Optional ScreenScraper, SteamGridDB, and RetroAchievements API credentials may
be added later by storing them in `gaming/prd` and extending the explicit
`DopplerSecret` allowlist.

## Severe vulnerability controller

The Vector overlay mounts the versioned controller policy, Cedar schema, and
subsystem policy modules at `/etc/agent-coordinator`. A dedicated sidecar runs
the checked-in reconciler every 15 minutes. It reads the current open
Dependabot alerts from GitHub and therefore catches up after Vector has been
offline without replaying webhook text. The JSON manifest pins the exact Cedar
bundle digest. The controller stops if the digest, schema validation, request
validation, or policy evaluation fails.

The controller is ordinary code. It leaves an exact passing Renovate pull
request to Renovate without starting an agent. When a proposal needs repair,
no proposal exists, or the alert needs a code mitigation, it admits one Work
Graph incident and calls the authenticated T3 API directly. T3 creates the
worker's worktree and provider session. There is no persistent controller
thread or scheduled controller task.

T3 Code remains a private NodePort reached through the tailnet. Do not add a
public Kubernetes Ingress, Gateway, LoadBalancer, webhook, or second Cloudflare
Tunnel for this controller. The sidecar receives its dedicated read-only
GitHub credential and the Work Graph credentials from scoped Kubernetes
secrets. It does not copy those values into Work Graph, logs, prompts, or
repository files.

The controller uses one Cedar decision point with separate policy modules for
GitHub, T3 Code, Work Graph, and deployment operations. It evaluates concrete
provider actions against current resource facts. A Cedar permit, the relevant
credential or runtime capability, and the provider's own controls must all
allow an operation. Any denial or unknown result stops it.
Repository writes must use a controller-owned non-default ref. Cedar forbids
direct default-branch writes, while the GitHub ruleset remains an independent
provider-side control.

Before unattended incident work, run the domain, launcher, and rendered
manifest checks. Start the sidecar with its GitHub credential unable to write
the repository. A usable Renovate proposal must not create an incident or
launch a T3 worker. A broken or absent proposal must create one Work Graph
incident and one deterministic T3 thread, then reuse both on the next
reconciliation. Keep any retired T3 webhook task and repository webhook
disabled; remove them after the sidecar has passed this proof.

Deploy later host changes from another tailnet member:

```bash
mise run //homelab:vector-rebuild
```

GNOME automatic suspend is disabled on both battery and external power. Closing
the lid on battery still suspends the laptop. On external power or while docked,
closing the lid leaves the machine running. Host activation refreshes the active
GNOME power daemon so a logged-in session cannot retain the old idle timeout
after a rebuild.

The MSI firmware starts the CPU fan at 60°C in advanced fan mode. The 50°C
monitor point captures the observed lower edge of its release hysteresis.
The guarded curve service changes only the first two CPU temperature
thresholds and keeps the factory fan speeds and every threshold from 64°C
upward. It reapplies the curve after resume. Stopping the service, including a
rollback to a generation that does not contain it, restores the factory
thresholds and silent fan mode. The helper refuses EC writes unless the laptop
model, board, firmware, and complete factory fan data match the verified Vector
values.

The thermal monitor keeps fourteen days of one-minute samples in
`/var/lib/vector-development-thermal-monitor/history.jsonl`. It also logs every
configured CPU temperature threshold crossing, the 50°C release point, fan
starts and stops, and changes to the EC fan percentage in the system journal.

## Remote power and encrypted boot

[ADR 026](/projects/homelab/adrs/026-vault-assisted-vector-remote-boot)
keeps full-disk encryption while making a deliberate remote boot possible.
The wired adapter accepts a magic packet and the initrd exposes SSH on port
2222. That SSH service has a separate host key and accepts only a forced
command that answers the pending LUKS request. It cannot provide a shell,
forward ports, or allocate a terminal.

The laptop must be connected to AC power and wired Ethernet. In UEFI setup,
enable Wake-on-LAN and disable ErP if it prevents the network adapter receiving
standby power. Reserve the laptop's wired MAC address in DHCP so its address
does not change. The wired NetworkManager profile has a lower route metric than
Wi-Fi, so Ethernet is preferred while it has carrier. Wi-Fi remains connected
as a fallback and becomes the default route if Ethernet is unplugged.

Provision the host-control Doppler secrets, initrd host key, and extra LUKS
keyslot once. The task discovers the wired address and MAC from the host,
generates a random 32-byte key directly into Doppler, and checks the exact LUKS
UUID before changing a keyslot. It prompts for the existing LUKS passphrase;
the passphrase is entered directly into `cryptsetup` and is not stored.

```bash
mise run //homelab:vector-remote-boot-provision
mise run //homelab:vector-rebuild
```

The secrets use `homelab/prd_remote_development_host`, the existing
controller-only host config. They do not use `prd_vector_development`, because
that config is injected into the Vector workload. Anyone running the power
tasks needs Doppler access to the host config, the matching SSH private key,
and local network access. Wake and shutdown are explicit:

```bash
mise run //homelab:vector-wake
mise run //homelab:vector-shutdown
```

`vector-wake` pins the initrd host public key from Doppler before sending the
LUKS key over SSH. Wake-on-LAN and initrd unlock use the reserved wired LAN
address. Once NixOS is running, the task prefers the LAN address for SSH and
health checks, with the Tailnet hostname as a fallback. `vector-shutdown` checks
the remote hostname and requires `vector-development` to be typed before it
powers off the laptop. GNOME login is not required for K3s, Tailscale, or T3
Code to start.

Keep the original LUKS passphrase. It remains the local recovery path if the
Mac mini, Doppler, DHCP, Ethernet, or initrd SSH is unavailable. To revoke the
remote path, remove its LUKS keyslot before deleting or rotating the Doppler
secret. Test the replacement key with `cryptsetup open --test-passphrase`
before removing the old slot.

## Reviewed NixOS update polling

The Raspberry Pi polls the public repository `main` branch every 15 minutes,
with a randomized delay of up to two minutes. This avoids coupling a merge to
an immediately available home network: a push or merge succeeds normally, and
the Pi catches up on its next run. There is no repository webhook, self-hosted
GitHub Actions runner, GitHub credential, or inbound port for this path.

`vector-development-update-paths.txt` is both the activation manifest and the
reviewed list of paths that can trigger a rebuild. The timer remains inert
until that manifest reaches `main`. Commits outside the list are ignored. A
failed update does not advance the successful revision, so it is retried on a
later poll.

The reconciler is typed Python rather than a shell state machine. Pydantic
validates and atomically serializes its JSON state. The remaining shell apply
program sequences system commands only. A separate checked-in Python helper
owns TCP probing and Wake-on-LAN packet construction, with direct unit tests.

For a relevant commit, the Pi checks the running system over the LAN, with a
Tailnet fallback. Wake-on-LAN and initrd unlock always use the wired LAN
address. The Pi wakes and unlocks Vector if necessary, stages the checked-out
revision as the next boot generation, reboots, unlocks it again, and runs the
full Vector health check over the first reachable path. Staging avoids
activating a new NVIDIA userspace against the old running kernel module. The
controller then verifies that
`nixos-version --configuration-revision` exactly matches the polled commit.
It checks for a running configured emulator before the rebuild and again before
the reboot. An active game leaves the update pending for a later timer run; the
second check protects a game launched while the new generation is building.
TCP probes cannot distinguish a powered-off machine from one that is booting,
so an unreachable initial state remains unknown. The controller leaves Vector
awake after the update rather than shut down a machine that may already have
been running.

Renovate owns routine package revision updates. Its Nix manager and automatic
lock-file maintenance update the committed `flake.lock` after the configured
release-age delay and repository checks. The Pi never rewrites the lock during
deployment. It applies the reviewed lock after the change reaches `main`, so
the running configuration remains reproducible. For a local candidate, run
`mise run //homelab:nix-update-nixpkgs` in a disposable checkout before passing
that clean checkout to the reconciler.

Install or update the Pi role and its scoped Doppler credential from the
controlling workstation:

```bash
mise run //homelab:ansible-bootstrap-vector-controller-identity
mise run //homelab:ansible-check-pi
mise run //homelab:ansible-configure-pi
mise run //homelab:vector-update-controller-credentials
mise run //homelab:ansible-verify -- --limit raspberry-pi
```

Run the bootstrap task only to create or display the Pi identity. Before the
first controller installation or after replacing the Pi, pin its printed
public key in the Ansible role default and Vector's `operatorKeys`, then deploy
that NixOS change to Vector. `ansible-configure-pi` refuses to enable the timer
when the on-disk identity differs from either checked-in pin.

The Pi holds a dedicated SSH private key and a read-only service token for the
existing controller-only Doppler config. Both are root-only files. The same
public key is accepted by normal SSH and by the initrd's forced unlock command;
it cannot obtain an initrd shell or port forwarding. The controller connects
to Vector on the home LAN and keeps strict host-key verification enabled.
