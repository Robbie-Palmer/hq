# Home Lab (code-as-config)

Before updating an existing Mac mini, follow the [service migration instructions](../shell/apps/mac-mini/README.md).

Host provisioning and recovery follow the
[NixOS host lifecycle contract](../docs/contracts/nixos-host-lifecycle.md).

This directory declares the home lab's machines as code, following the layout
planned in [ADR 007](/projects/homelab/adrs/007-nixos-gpu-worker). The goal is
the same one that motivates the whole lab, the same config in produces the
same system out, every change is reviewable and rollbackable, and nothing is
hand-edited on a box that then forgets it.

All services are reachable only over the home LAN and the
[Tailscale](/projects/homelab/adrs/000-tailscale) tailnet. The router
forwards no ports, so nothing is ever public.

The MSI Vector laptop is a graphical NixOS workstation and an independent
development plane. [ADR 025](/projects/homelab/adrs/025-graphical-nixos-development-workstation)
records its architecture, and its installation and commissioning runbook is in
[`docs/vector-development.md`](docs/vector-development.md).

## Proton Pass and Mail Bridge

Run `mise //homelab:ansible-configure-proton` locally on the Mac mini.
Vector installs the same tools for the operator with
`mise //homelab:vector-rebuild`. The gaming account and K3s workloads get
no Proton session. Run `mise //homelab:proton-agent-test` for offline tests.

### Enrol a Pass agent

In Proton Pass, keep a dedicated vault named `Agent access`. Create one
synthetic login called `Canary` with a generated password and no real
account. Each enrolled agent can read **every item** placed in that vault.
Leave private and household logins in their existing vaults. Keep scoped
service tokens and deployment secrets in Doppler.

On the Mac, use a terminal in the operator's unlocked desktop session.

```bash
proton-agent enrol t3-mac-mini
proton-agent check
```

For Vector, run `mise //homelab:vector-proton-agent-enrol` in a private
terminal on the operator laptop. This runs enrolment and the check over
SSH as `robbie` without a graphical session on Vector.
Press Enter when ready. Approve the CLI login in the browser within
ten minutes. If the browser does not open, follow the link printed in
the terminal. Keep the link out of logs and chat.

The launcher creates a one-month viewer token and signs out of the
temporary owner session. The Mac stores the token in the login keychain.
Vector uses `systemd-creds` to encrypt it for the operator on this host
in `~/.local/share/homelab/proton-agent.cred`. A successful check confirms
that the agent can resolve the dummy password without printing it.
On Linux outside NixOS the launcher also needs `secret-tool` and a running
Secret Service. Never put a token in Nix, Ansible facts or shell history.

### Renew before expiry

Check the expiry dates in Pass under **Settings → Access tokens**.
Allow a few days before each one-month token expires. Run
`proton-agent renew` on the Mac and Ubuntu desktop. For Vector, run
`mise //homelab:vector-proton-agent-renew` from the operator laptop.
Approve each owner sign-in separately. The launcher identifies the agent
from the current token, replaces the stored credential, signs out of
the owner session and checks the new token against `Canary`.

[Proton invalidates the old token immediately](https://developer.proton.me/pass-cli/reference/agent)
and keeps the agent's grants. If the token already expired or saving
the replacement failed, revoke any remaining entry in Pass and repeat
enrolment on the affected host. Mail Bridge has its own session.

### Run a trusted command

Pass a reason for the audit log and supply only the required references.
For example, this checks that a script can receive the dummy username.

```bash
LOGIN='pass://Agent access/Canary/username' \
  proton-agent run 'Check login injection' sh -c 'test -n "$LOGIN"'
```

The child can read the resolved values. Output masking cannot prevent it
from saving them. Only run trusted code in a trusted directory. Any program
running as the operator can potentially use the token. On Vector, the
host administrator can also access the operator's credentials.
Review activity and revoke the old token in Pass web under **Settings →
Access tokens** before enrolling a replacement. Removing an entry from the
local keychain alone leaves the remote token active.

### Mail

Sign in directly to Proton Mail Bridge once on each machine that needs
mail. Choose **Set up later** when asked about a client. Bridge saves
its session locally and may need a fresh login if the session is revoked.
Use the local IMAP and SMTP credentials shown by that instance of Bridge
and keep both listeners on loopback. A Pass token grants no mailbox access.

The Mac role opens Bridge and adds a LaunchAgent for future graphical
logins. Confirm the macOS first-launch prompt and leave Bridge's own
automatic startup setting off to avoid a second login item. The Mac
requires an unlocked login keychain after a restart.

For headless Vector, run `mise //homelab:vector-proton-bridge-login`
from a private terminal on the operator laptop. At the Bridge prompt,
enter `login`, follow Proton's prompts, then enter `exit`. Answer `y`
only after successful sign-in to start `vector-proton-bridge` now and
at boot. Do not start the desktop Bridge alongside this service.

The service runs as `robbie` with its own data, cache and keyring under
`~/.local/share/homelab/mail-bridge`. A host-encrypted credential unlocks
the keyring. Anyone with operator or root access on Vector can potentially
access the session. Keep the Proton account password and second factor
out of configuration, vaults shared with agents and deployment secrets.
To disable startup, remove the `enabled` file in that directory and stop
`vector-proton-bridge` with systemctl on Vector. Stopping the service
preserves the session. Use Bridge's `logout` command to sign out.

## DVD import worker

The ASUS desktop imports authorised, unprotected DVD-Video discs. Its NixOS
module keeps MakeMKV inside source adapters, selects the longest movie title or
an operator-approved list of TV titles, and gives HandBrake a full-quality MKV
source. Movie and episode jobs can resume after a failed stage. The Mac mini
receiver verifies SHA-256 checksums before moving files into the Jellyfin
library.

The private transfer key must exist on the ASUS as
`~/.ssh/id_ed25519_dvd_import` with mode `0600`. Restore the private key that
matches `dvd_import_receiver_asus_public_key` in
`../ansible/roles/dvd_import_receiver/defaults/main.yml` over a secure channel.
Keep the private key out of this repository.

To rotate the key instead, generate it on the ASUS, replace the tracked public
key with the contents of the new `.pub` file, and commit that change before
configuring the receiver:

```bash
install -d -m 0700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_dvd_import \
  -C dvd-import@asus-desktop
chmod 0600 ~/.ssh/id_ed25519_dvd_import
```

From the Mac mini, install the matching receiver key restriction, then deploy
the ASUS NixOS module:

```bash
mise run //homelab:ansible-configure-dvd-import-receiver
mise run //homelab:asus-deploy
```

On the ASUS, run a movie import with inferred disc metadata or explicit
metadata:

```bash
dvd-import
dvd-import "Movie title" 2024 h264
```

On the ASUS, TV imports need the original series year, season, first episode,
and an ordered title selection. Omit the selection to review the staged title
durations at an interactive terminal:

```bash
dvd-import-tv "Show name" 2020 1 1
dvd-import-tv "Show name" 2020 1 1 h264 1,2,4
```

Both physical-disc adapters stop when the drive reports CSS, CPPM, or an
unknown protection type. The importer does not include a protection bypass.

[ADR 021](/projects/homelab/adrs/021-cloud-remote-development-plane) proposes
an off-site t3-code environment for continuity during a home power or broadband
outage. It is an independent, single-node K3s cluster on a NixOS VPS, not a
remote member of the home cluster. The two environments share declarations and
handoff through GitHub branches rather than sharing live application state.

## Remote development plane

The NixOS host lives under `nix/hosts/remote-development/`. Disko owns the VPS root
disk, including the K3s datastore and image store. The attached Hetzner volume
is encrypted with LUKS2, mounted at `/srv/remote-development`, and holds t3-code
state, coding-agent authentication, repositories, worktrees, and rebuildable
tool caches. Terraform owns only the Hetzner server, firewall, public SSH key,
and volume.

The cloud K3s server is independent from the home cluster. The Kustomize base
under `../kubernetes/apps/t3-code/` contains shared workload policy. The `home` and
`remote-development` overlays provide separate local volumes, scheduling,
resource limits, Doppler configs, and tailnet ports. Deployment tasks verify
the exact Kubernetes context and every node's location label before applying.

The remote workspace definitions live under
`../kubernetes/overlays/remote-development/workspaces/`. The default overlay applies only
the `operator` workspace. It keeps namespace `t3-code`, durable volume path
`/srv/remote-development/t3-code`, rebuildable cache path
`/srv/remote-development/t3-code-cache`, and tailnet HTTPS port 443. This
single VPS is not a multi-user host.

### First commissioning

Create two Doppler configs before installation:

- `homelab/prd_remote_development_host` stores the restricted
  `DATA_VOLUME_LUKS_KEY` and the one-use `TAILSCALE_AUTH_KEY`.
- `homelab/prd_remote_development` supplies runtime values to the Doppler
  Kubernetes Operator. Set `AGENT_AUTH_ENCRYPTION_KEY` there to a random
  32-byte value so the recipe Agent Auth MCP server encrypts its persisted
  host and agent keys. Do not put interactive OAuth sessions in this config.

The operator workspace also reads `personal-site/dev_agent` through a separate
read-only Doppler token. Keep only `CF_ACCESS_CLIENT_ID`,
`CF_ACCESS_CLIENT_SECRET`, and `CLOUDFLARE_PAGES_HOST` there. The installation
task stores that token as `t3-code/doppler-agent-token`.

Vector also reads `personal-site/dev_agent_observability` through its own
read-only Doppler token. That config contains `POSTHOG_PERSONAL_API_KEY`,
`POSTHOG_PROJECT_ID`, and `POSTHOG_QUERY_HOST`. The personal key is restricted
to this project and the `query:read` and `tracing:read` scopes. It is separate
from the PostHog administration key used by Terraform. The Vector overlay
exposes the credentials only to the operator T3 Code container and installs
`posthog-query` for the supported read-only calls.

Work Graph access uses another read-only token, scoped to
`work-graph/prd_work_graph`. The operator selects only the API URL, allowed
origin, and Access client pair from that config. It renames the Access pair to
the Work Graph-specific environment variables before injecting them into the
operator workspace. The workload never receives the Doppler service token or
the database and infrastructure credentials held in the same config. The
pilot namespace does not receive Work Graph access.

Build the host, encrypt the empty volume, and install NixOS while Terraform's
single bootstrap SSH CIDR is active:

```bash
mise run //homelab:nix-flake-check
mise run //homelab:remote-build
mise run //homelab:remote-volume-prepare
mise run //homelab:remote-install
```

The flake implements version 1 of the Personal Engineering Platform
[Nix flake contract](/projects/personal-engineering-platform/adrs/038-versioned-nix-flake-contract).
Use `mise run //homelab:nix-flake-show` to inspect its outputs,
`mise run //homelab:nix-format` to format Nix files, and
`mise run //homelab:nix-develop` to enter its default development shell.

Before enrolling the server, define `tag:remote-development` in the tailnet
policy and grant only the intended operator identities access to SSH, HTTPS,
and the Kubernetes API on that tag. Generate an auth key with these settings:

- One-off enabled.
- Tag set to `tag:remote-development`.
- Pre-approved enabled if device approval is in use.
- Ephemeral disabled, because this server must retain its tailnet identity.

Store the key without putting it in shell history. This command accepts the
value interactively and finishes when a line containing only `.` is entered:

```bash
doppler secrets set TAILSCALE_AUTH_KEY \
  --project homelab \
  --config prd_remote_development_host \
  --visibility restricted
```

Start Tailscale on the operator workstation, then complete enrollment and
cluster setup:

```bash
mise run //homelab:remote-tailscale-enrol
mise run //homelab:remote-kubeconfig
mise run //homelab:doppler-operator-install-remote
mise run //homelab:k3s-dry-run-remote
mise run //homelab:k3s-deploy-remote
mise run //homelab:remote-health
```

Kubeconfig refreshes preserve the first trusted K3s certificate authority. If
an intentional cluster rebuild changes it, verify the rebuild over the
authenticated host connection and set
`REMOTE_DEVELOPMENT_ACCEPT_NEW_KUBE_CA=1` for one refresh.

The workload image normally arrives from GHCR. For a first install before the
registry package exists, build, test, and load it over SSH before deployment:

```bash
mise run //homelab:t3-image-build
mise run //homelab:t3-image-check
mise run //homelab:t3-image-load-remote
```

For later image upgrades, publish the checked image and run:

```bash
mise run //homelab:t3-image-deploy-remote
```

The deployment waits for the T3 database to report no active or queued work,
then applies the remote overlay and verifies the replacement pod. It stops
without changing the deployment if it cannot understand the live database.

After tailnet SSH, HTTPS, and the health task pass, set Terraform's
`bootstrap_mode_enabled` to `false` and `bootstrap_ssh_cidrs` to `[]`, review a
new plan, and apply it. Reboot once more and rerun `remote-health`. Never remove
public SSH first.

### Agent authentication

Interactive CLI sessions stay on the encrypted volume. Codex uses file-based
credential storage inside the container because a system keyring is not
available. Keep each subscription in its own `CODEX_HOME` and use device-code
login from a shell in the t3-code pod:

```bash
CODEX_HOME=/data/home/.codex codex login --device-auth
CODEX_HOME=/data/home/.codex-personal codex login --device-auth
```

T3 labels the second provider `codex2`. Its shadow home keeps
`auth.json` separate while sharing the main Codex configuration, skills, and
session state. The image bootstrap keeps its existing colour, enabled state,
and extra configuration when it adds this provider. The bootstrap also sets
GPT-5.6-Sol with high reasoning as the new-thread default for every Codex
provider. It builds the custom model catalog from Codex's cached catalog, so
the other available models remain selectable. To refresh that snapshot, remove
`models_cache.json` and `model-catalog.json`, restart once to fetch the current
catalog, then restart again to apply the preferred defaults to it.

#### Adding a Codex provider

`scripts/codex-add-provider.mjs` registers an additional Codex subscription and
starts its login. It detects the environment: inside a t3-code pod it targets
`/data/home`, symlinks shared state into a new shadow home such as
`/data/home/.codex-<name>`, and uses device-code login; on a workstation it uses
`~/.codex-t3/<name>`, edits `~/.t3/userdata/settings.json`, and opens the
browser login. Run it from the repo checkout, in a pod shell for a remote
environment and on the workstation for the desktop client:

```bash
mise run //homelab:codex-add-provider codex-4 --slug alt
```

The instance id in the t3-code settings must differ from every existing Codex
instance in that settings file. The instance id and slug are independent, so
the same subscription can use a different id on each environment, for example
`codex4` in a pod and `codex-4` on the desktop. Omit `--slug` to name the
shadow home after the instance id. `--accent` overrides the colour (default
next unused palette entry), `--device-auth`/`--browser-auth` force a login
mode, and `--no-login` registers without signing in. The remote image's
bootstrap preserves extra instances it did not create, so a registered pod
instance survives pod restarts.

The script never reads the primary `auth.json`; the new account's credentials
are written only into its own shadow home. Verify the instance appears in the
client under the right label, then restart the pod or desktop client once.

The resulting `auth.json` files contain access tokens. Do not copy them into an
image, Doppler, Kubernetes manifests, Terraform, logs, tickets, or chat. GitHub
access should use a fine-grained repository token or GitHub App held in the
remote workload Doppler config. Other interactive coding-harness sessions
belong under `/data/home`, not in an image layer.

The remote workspace image includes the Better Auth Agent Auth client and
registers a reuse-aware MCP server as `recipe-agent` in the primary Codex
configuration. Codex starts the stdio process when a thread uses one of its
tools. A thread's first `connect_agent` call reuses the newest matching active
connection unless it explicitly requests fresh approval or asks for constrained
capabilities. The pinned client does not expose enough stored constraint detail
to prove that two constrained grants match. Host and agent state lives under
`/data/home/.codex/agent-auth/recipes` on the encrypted persistent volume. The
K3s deployment reads `AGENT_AUTH_ENCRYPTION_KEY` from
`homelab/prd_remote_development` and refuses to start without it. After the
first deployment, create an enrollment code under Recipe Settings, then give
that code to the agent so it can enroll and request pantry capabilities.

### Tailnet QA ports

The operator workspace reserves ports 3000 through 3004 for browser QA. Run
the application on an unused port and bind it to `0.0.0.0`, then open the same
HTTPS port on the remote-development MagicDNS name. For example, an app on
port 3000 is available at:

```text
https://remote-development.<tailnet-name>.ts.net:3000/
```

Tailscale terminates HTTPS on the host and proxies the request through the
matching Kubernetes NodePort to the operator pod. Stop the application when
QA finishes so another agent can reuse the slot. These ports do not provide
the pod with outbound access to other tailnet devices.

### Pair T3 Code over Tailscale

The operator T3 server is available only through Tailscale Serve. To add it to
a T3 Code desktop client, create a short-lived pairing link inside the running
pod:

```bash
ssh root@remote-development
pod=$(k3s kubectl --namespace t3-code get pod \
  --selector=app.kubernetes.io/name=t3-code \
  --field-selector=status.phase=Running \
  --output=jsonpath='{.items[0].metadata.name}')
k3s kubectl --namespace t3-code exec "${pod}" \
  --container t3-code -- \
  t3 auth pairing create \
    --base-dir /data/home/.t3 \
    --ttl 10m \
    --label tailscale-desktop \
    --base-url https://remote-development.<tailnet-name>.ts.net
```

Paste the printed pairing link into T3 Code's environment pairing screen. The
one-time token becomes a revocable client session, and the desktop stores that
connection in its encrypted connection catalog. The server and agent traffic
remain on the tailnet. This setup does not require a T3 account or T3 Connect.

### Memory pressure

The host uses a zstd-compressed zram swap device capped at 25 percent of RAM,
about 2 GiB on the current server. Kubelet tolerates host swap but keeps
`NoSwap` behavior for pods. This gives K3s, Tailscale, SSH, and other host
processes room to survive a short spike without letting a T3 workload exceed
its Kubernetes memory limit or hide sustained pressure in slow paging.

Zram is a last buffer. Investigate any non-trivial swap use and memory pressure
rather than raising pod limits. Disk capacities stay unchanged, so a full
`/tmp`, cache, root filesystem, or persistent volume still needs storage
housekeeping.

### Project quotas

The NixOS definition mounts the data filesystem with project quotas. A systemd
oneshot assigns project IDs to existing files, makes new descendants inherit
them, and applies these hard limits before K3s starts:

| Path                                    | Contents                        | Limit  | Inodes    |
| --------------------------------------- | ------------------------------- | ------ | --------- |
| `/srv/remote-development/t3-code`       | Durable operator workspace data | 55 GiB | 3,000,000 |
| `/srv/remote-development/t3-code-cache` | Rebuildable operator caches     | 30 GiB | 2,000,000 |

The 98 GiB formatted filesystem retains about 13 GiB outside those quota
ceilings. The cache cannot consume durable workspace capacity, and deleting it
must never remove T3 state, worktrees, branches, credentials, or sessions.
The durable PV and bound claim retain their original 90 GiB capacity for
upgrade compatibility because Kubernetes cannot shrink a claim. The ext4
project quota is the authoritative 55 GiB hard limit.

Fresh volumes created by `remote-volume-prepare` have the required ext4
features from the start. The existing volume was upgraded on 2026-09-14. The
procedure below records that completed migration for recovery context; do not
repeat it on the current volume. Enabling these features on another legacy
volume changes filesystem metadata and needs a short outage.

#### Historical project-quota migration

Do not run this operation until `/srv/remote-development` has a verified,
encrypted backup outside this Hetzner volume. The e2fsprogs undo file below is
useful for an operator mistake, but it cannot recover from a power loss and is
not a backup.

Build the new generation before the maintenance window:

```bash
mise run //homelab:remote-build
```

Open a root shell over Tailscale. Confirm the source, filesystem type, inode
size, and current feature list. Stop if the source is not the expected mapper,
the type is not ext4, or the inode size is below 256 bytes.

```bash
ssh root@remote-development
cd /root
findmnt --noheadings --output SOURCE,FSTYPE,OPTIONS /srv/remote-development
tune2fs -l /dev/mapper/remote-development-data \
  | grep -E '^(Filesystem features|Inode size):'
```

Stop K3s, check for remaining users of the mount, and unmount it. If `umount`
reports that the filesystem is busy, investigate the processes shown by
`fuser`. Do not use a forced unmount.

```bash
systemctl stop t3-code-tailscale-serve.service k3s.service
fuser --mount --verbose /srv/remote-development || true
umount /srv/remote-development
```

Run a filesystem check, enable project tracking and the internal project quota
inode, then check the filesystem again. Exit status 1 from `e2fsck` means it
fixed errors; any higher status needs investigation before mounting the
volume.

```bash
check_ext4() {
  e2fsck -f /dev/mapper/remote-development-data
  check_status=$?
  if [ "${check_status}" -gt 1 ]; then
    echo "e2fsck failed with status ${check_status}; stopping maintenance" >&2
    return "${check_status}"
  fi
  return 0
}

check_ext4 || exit $?
tune2fs \
  -z /root/remote-development-before-project-quota.e2undo \
  -O project \
  -Q prjquota \
  /dev/mapper/remote-development-data
check_ext4 || exit $?
```

Mount the volume with the option expected by the new definition, verify it,
then leave the remote shell:

```bash
mount \
  -o noatime,prjquota \
  /dev/mapper/remote-development-data \
  /srv/remote-development
findmnt --noheadings --output SOURCE,FSTYPE,OPTIONS /srv/remote-development
exit
```

Switch without the automatic health check because K3s was deliberately
stopped. Start the quota unit and workloads, then run the full check:

```bash
REMOTE_DEVELOPMENT_SKIP_HEALTH=1 mise run //homelab:remote-rebuild
ssh root@remote-development \
  'systemctl start remote-development-project-quotas.service k3s.service t3-code-tailscale-serve.service'
mise run //homelab:remote-health
ssh root@remote-development \
  'repquota --project --verbose --no-names --output=csv /srv/remote-development'
```

The report must contain projects 2000 and 2002 with the limits listed
above. Keep the undo file until the host has rebooted and the health check has
passed again. If the NixOS switch fails, leave the volume mounted with
`prjquota`, start the old `k3s.service` and
`t3-code-tailscale-serve.service`, and investigate before retrying.

The manifest test renders every Kustomize overlay, validates every object with
Flux Schema, and checks the final workspace objects by kind, name, namespace,
and field value. Missing schemas fail the test. The server-side dry run remains
the final check against the CRD and admission behavior installed on the live
cluster.

External alert setup and host-replacement steps are in the
[remote development observability runbook](docs/remote-development-observability.md).

### Work Graph agent coordinator

The coordinator is paused while its first pilot is reviewed.
`agentCoordinatorEnabled` in `nix/hosts/remote-development/default.nix` must remain
`false` until that review is complete. A NixOS deployment keeps the service
disabled, so a host reboot cannot restart ticket intake.

When enabled, `remote-development-agent-coordinator.service` runs a bounded
pilot. It can admit 12 distinct tickets in total and own at most three
unresolved tickets at once. Releasing or cancelling a ticket frees a concurrent
slot but does not restore the pilot budget. Once the twelfth ticket is
admitted, the coordinator continues to observe its tracked tickets but does
not take another one. Resetting the persisted admission counter and enabling
the service are separate, deliberate operator actions.

A ticket keeps its concurrent slot while it is active, blocked, stale, or
waiting for human input. When a human resolves a blocking attention request,
the coordinator can start a new thread for that same ticket without consuming
another admission.

The service polls every 30 seconds and starts at most one thread per poll. It
injects the work through the T3 server running in the operator pod. Before a
launch it requires container memory use below 70 percent, ten-second full
memory pressure below 5 percent, and ten-second full I/O pressure below 10
percent. A closed admission gate leaves the ticket in Work Graph for a later
poll. Existing ownership above the new ceiling drains naturally without
killing threads.

The coordinator waits one hour before retrying a ticket that still appears
ready or stale after a launch. Its ownership and launch records survive
service and pod restarts in
`/srv/remote-development/t3-code/home/.t3/work-graph-coordinator/state.json`.
The file contains ticket and T3 thread IDs, timestamps, stages, and bounded
error labels. It contains no credentials or prompts.

Documentation tickets are excluded before the coordinator records ownership.
The launcher applies the same check before it creates a thread. Automatic
routing uses GPT-5.6 Sol for every admitted ticket and varies reasoning effort
with complexity. It never selects Astra. Tickets that describe a protected
external mutation use workspace-write sandboxing, so ordinary reads and file
edits proceed without approval while commands outside the workspace still need
human approval. The synchronous T3 setup trusts `.mise.toml`; worker prompts
tell agents not to repeat that command.

The coordinator runs the launcher from the clean `main` worktree. On startup
it installs locked repository dependencies and the checked-in Work Graph CLI
if the rebuildable tool cache is empty. Update that worktree before deploying a
coordinator change. Check its service and safe status without reading agent
credentials:

```bash
ssh root@remote-development systemctl status remote-development-agent-coordinator.service
ssh root@remote-development \
  jq . /srv/remote-development/t3-code/home/.t3/work-graph-coordinator/health.json
```

`mise run //homelab:remote-health` accepts the declared paused state. When the
service is enabled, the check requires a reconciliation less than three minutes
old and validates the three-ticket concurrency ceiling and 12-ticket pilot
budget. Netdata records whether the service is enabled before it evaluates
service or admission alerts.

### Updates, rollback, and backups

Build every NixOS change first, then switch it over to the tailnet:

```bash
mise run //homelab:remote-build
mise run //homelab:remote-rebuild
```

Automatic NixOS upgrades are disabled so an unattended update cannot strand
the remote host. Review NixOS security advisories and flake update PRs at least
weekly, expedite critical fixes, and use the build-then-rebuild sequence above
for every update.

Reverting the configuration and rebuilding is the normal rollback. NixOS boot
generations provide console recovery. Workload rollback restores the previous
image reference from Git and reapplies the cloud overlay.

Hetzner server backups are disabled because they cover the reproducible root
disk and exclude the attached volume. They would speed up root recovery, but
they would not protect the data that matters here. LUKS encryption and Hetzner
volume replication are also not backups.

The operator workspace now uses restic to send encrypted snapshots to the
private `remote-development-workspace-backups` Cloudflare R2 bucket. The versioned
inventory in `../shell/apps/remote-development-backup/inventory.json` fixes the workspace,
destination, six-hour schedule, eight-hour freshness limit, and retention policy.
The repository holds paths and policy only. The R2 access key and independent
restic password stay in Doppler config
`homelab/prd_remote_development_backup` and on the host under
`/var/lib/remote-development-backup` with mode `0600`.

The backup preserves T3 Code userdata and in-flight Git changes. Before each
snapshot it uses SQLite's online backup operation for the T3 databases, then
exports each dirty worktree as a binary patch, an archive of non-ignored
untracked files, and a Git bundle when the worktree has commits that are not on
any remote. Clean repositories are omitted because GitHub is their recovery
source.

The job does not back up Codex homes, provider sessions, authentication
material, browser profiles, logs, complete repositories, package stores,
build output, or the separate `/srv/remote-development/t3-code-cache` tree.
NixOS and the Kubernetes manifests recreate the host, application, and tool
configuration. Doppler recreates runtime secrets.

The timer runs at 00:17, 06:17, 12:17, and 18:17 UTC with up to 15 minutes of
random delay. It keeps every snapshot for 14 days. A minimum of eight snapshots
survives if the schedule stops, which also gives the first narrowed backup
roughly two days of overlap with the previous full-workspace snapshots. A
successful run checks one percent of repository data, prunes expired snapshots,
and writes `/var/lib/remote-development-backup/status.json`. That status
contains timestamps, state, and the failed step. It contains no source file
names, endpoints, or credentials.

The managed plan limits this workload to Object Read & Write on
`remote-development-workspace-backups`. Its Doppler config owns:

| Name | Purpose |
| --- | --- |
| `CLOUDFLARE_R2_CREDENTIALS` | Managed bucket-scoped R2 credential bundle |
| `RESTIC_PASSWORD` | Encrypts repository metadata and contents |

The reviewed bootstrap stores the credential bundle in the dedicated Doppler
config. Install the resulting credential file on the host with:

```bash
mise run //homelab:remote-backup-credentials
```

Install credentials after a host replacement, then run and inspect the first
backup:

```bash
mise run //homelab:remote-backup-credentials
mise run //homelab:remote-backup
mise run //homelab:remote-health
```

For a recovery test, create an empty target on a host with the credential
files and run the installed restore command. Restic recreates the absolute
source path beneath the target. The command fails if the target is not empty
or the restored T3 databases and worktree export manifest are missing. It
installs the consistent database copies into the restored T3 userdata tree.

```bash
install -d -m 0700 /var/tmp/operator-workspace-restore
remote-development-workspace-restore /var/tmp/operator-workspace-restore
```

Each directory under
`var/lib/remote-development-backup/staging/in-flight-worktrees` contains the
original relative worktree path and revision in `metadata.json`. Recover an
unfinished worktree by cloning its repository from GitHub, fetching
`unpushed.bundle` when present, applying `tracked.patch`, and extracting
`untracked.tar.gz`. Empty files are valid and may be absent when that kind of
local state did not exist.

The user export is a different artifact. It retains repositories and session
history but removes provider tokens, cookies, SSH keys, Doppler state, cloud
credentials, and provider authentication databases according to the reviewed
`export-excludes.txt` file:

```bash
remote-development-workspace-export \
  /srv/remote-development/t3-code \
  /var/tmp/operator-workspace-export.tar.gz
```

Revoke provider sessions before delivering an export. Inspect its file list
with `tar -tzf` before transfer, then remove the host copy after the recipient
confirms its checksum.

## Fleet inventory and checks

[ADR 019](/projects/homelab/adrs/019-ansible-k3s-migration-bridge) introduces
Ansible as a temporary host-discovery and migration tool. mise installs the
pinned Ansible Core release and remains the command interface:

```bash
mise run //homelab:ansible-inventory
mise run //homelab:ansible-syntax
mise run //homelab:ansible-lint
mise run //homelab:ansible-facts
mise run //homelab:ansible-discover-pi
mise run //homelab:ansible-verify
mise run //homelab:ansible-check-mac
mise run //homelab:ansible-configure-mac
mise run //homelab:ansible-verify-ente-fail-closed
```

The facts and verification commands connect to each live host in turn without
changing remote state. The Mac configuration command owns the native Ente job,
daily T3 worktree cleanup, and a separate `homelab-k3s` Colima profile. The
cleanup retains branches and archives dirty tracked and untracked files in
durable `refs/t3-worktree-archive/...` refs before removing a checkout. See
[`../ansible/README.md`](../ansible/README.md) for first-connection setup and the
reviewed apply command, cleanup policy, profile boundaries, and ADR 019
acceptance run.

[ADR 024](/projects/homelab/adrs/024-doppler-secrets) assigns homelab secrets
to the separate Doppler `homelab` project. Check access without printing values
with `mise run //homelab:doppler-check`. Native session databases such as the
Ente CLI database stay local. Do not upload them to Doppler.

## Jellyfin on the Mac mini

Jellyfin (ADR 008) runs with the media automation applications in the home
K3s cluster. Its configuration lives under
`~/.local/share/homelab/k3s/media/jellyfin`, outside the repository and Colima
VM. The library remains on the Expansion disk.

### Jellyfin one-time bootstrap

Use the media-stack bootstrap below. The shared provisioner completes the
Jellyfin wizard, creates the TV and movie libraries, and installs the pinned
Trakt plugin.

The service remains available at:

- **Local**: `http://localhost:8096`
- **LAN** (Fire TV Stick): `http://<hub-lan-ip>:8096`
- **Tailnet** (phone / laptop): `http://<hub-tailscale-ip>:8096`

### Jellyfin day-to-day

```bash
mise run //homelab:media-k3s-status
kubectl --context colima-homelab-k3s --namespace media logs deployment/jellyfin
kubectl --context colima-homelab-k3s --namespace media rollout restart deployment/jellyfin
```

### Jellyfin upgrading

1. Change the image tag in `../kubernetes/apps/media/jellyfin-deployment.yaml`.
2. Run `mise run //homelab:k3s-deploy-home-media`.

### Jellyfin caveats

- The router forwards no Jellyfin ports. LAN and tailnet clients can reach the
  LoadBalancer service.
- The Ansible role checks the Expansion volume UUID before it creates media
  paths or starts the K3s profile.
- The VPN gate does not scale Jellyfin. LAN and tailnet playback stay
  available during a host VPN outage while the acquisition applications stop.

## Media automation on the Mac mini

The *arr stack (ADRs 014-018) feeds the Jellyfin library automatically:
[Prowlarr](/projects/homelab/adrs/014-prowlarr-indexer-management) manages
the torrent indexers and syncs them to Sonarr (TV) and Radarr (movies), which
send grabs to the containerized
[qBittorrent](/projects/homelab/adrs/015-single-containerized-torrent-client)
and import finished downloads into `/media/TV` and `/media/Movies` with
Jellyfin-friendly names.
[Recyclarr](/projects/homelab/adrs/016-recyclarr-trash-guides) keeps both
apps' quality profiles on the TRaSH Guides with a nightly sync.

K3s owns the media deployments. Ansible owns the host boundary: the Colima
profile, durable mounts, exact disk check, deployment reconciler, and nightly
backup. It installs the operational runtimes outside the checkout, so deleting
a repository checkout cannot stop the launchd jobs. qBittorrent
shares its pod network with Gluetun. Gluetun's firewall leaves it no fallback
route when the Proton WireGuard tunnel is down. Prowlarr sends public requests
through Gluetun's cluster-only HTTP proxy while bypassing local service calls.
A network policy denies Prowlarr any direct public fallback route.

Web UIs (LAN/tailnet only): Prowlarr **9696**, Sonarr **8989**, Radarr
**7878**, qBittorrent **8080**, and Bindery **8787**. Login is `admin` for the
Arr applications and qBittorrent; qBittorrent's password is stored in
`~/.local/share/homelab/k3s/media/.env`. Bindery prompts for its administrator
account on first use.

### Media automation one-time bootstrap

Mount the Expansion disk. Before the first programmable VPN deployment, sign
in at `account.protonvpn.com` and choose a paid Proton VPN plan. Proton Free
does not include the P2P servers or port forwarding required by this setup.
Proton describes paid plans as covered by a 30-day money-back guarantee rather
than a free trial.

In the Proton account, open **Downloads -> WireGuard configuration**. Create a
GNU/Linux configuration, choose a server marked with the P2P double-arrow,
enable NAT-PMP, and leave Moderate NAT disabled because Proton does not support
it together with port forwarding. Download the generated `.conf` file and copy
only the value after `PrivateKey =` into Doppler through the CLI's interactive
value prompt:

```bash
doppler secrets set PROTON_VPN_WIREGUARD_PRIVATE_KEY \
  --project homelab \
  --config prd \
  --visibility restricted
```

Do not commit the downloaded configuration or paste the key into chat. Delete
the local `.conf` after Doppler stores the key.

The qBittorrent trial pins Gluetun to the public endpoint, server key, and tunnel
address from Proton's generated Netherlands NL-880 configuration. The nearby
country makes exit-location checks and before/after benchmarks repeatable. The
exact generated endpoint avoids Proton servers that advertised port forwarding
but stalled during the live NAT-PMP test. Regenerate the configuration and
change the public values in
`../kubernetes/overlays/home-media/programmable-vpn-settings.yaml` if Proton retires that
server or another P2P location is a better fit. The Fire TV country remains an
independent choice in the Proton Android TV app.

Keep Hotspot Shield connected for the migration. Then run these commands in
order:

```bash
mise run //homelab:media-vpn-doppler-install
mise run //homelab:k3s-dry-run-home-media
mise run //homelab:k3s-deploy-home-media
mise run //homelab:ansible-check-mac
mise run //homelab:ansible-configure-mac
mise run //homelab:media-k3s-provision
```

The Ansible apply creates every host directory required by the persistent
volumes and installs the reconciler and backup jobs. Apply the Gluetun workload
before replacing the old host-VPN gate. This order prevents the old
qBittorrent pod from starting on the residential route between the two
changes. The Doppler operator copies only the WireGuard private key into the
media namespace.

The provisioner creates the credential file on a fresh host, waits for the
applications, completes Jellyfin setup, and wires the download clients, root
folders, indexers, recycle bins, quality profiles, and Trakt lists. Sonarr and
Radarr still need one interactive Trakt OAuth grant each.

The deploy task also builds
[ShelfBridge](https://github.com/selmant/shelfbridge) from a pinned commit in
the isolated Colima runtime. The local image rejects foreign and unknown
languages, separates search and download timeouts, and retries a second LibGen
mirror before failing a grab. ShelfBridge remains cluster-internal. Its public
requests and Bindery's public requests use Gluetun's HTTP proxy, and a network
policy denies either workload a direct public fallback route.

The task creates independent ShelfBridge and Bindery API keys under
`~/.local/share/homelab/k3s/media/`, stores them in owner-only files, and
reconciles the matching Kubernetes Secrets. Bindery keeps its database under
`~/.local/share/homelab/k3s/media/bindery`, reads completed files from
`/downloads`, and imports into `/media/Books` or `/media/Audiobooks`. Run
`mise run //homelab:ansible-configure-mac` before the first deployment so the
host-backed directories exist.

Provisioning registers ShelfBridge's English-only Torznab feed in Prowlarr and
configures Prowlarr's FlareSolverr proxy. The `flaresolverr` tag is added to
1337x and TorrentDownload without removing operator-managed tags;
TorrentDownload remains disabled while its challenge response is invalid.
qBittorrent may reach ShelfBridge over only the K3s pod and service networks,
while Gluetun keeps public torrent and webseed traffic tunnel-only.

### Media automation day-to-day

```bash
mise run //homelab:media-k3s-status
mise run //homelab:media-pipeline-status
mise run //homelab:media-download-health-dry-run
mise run //homelab:media-k3s-provision
mise run //homelab:media-k3s-backup
```

`media-pipeline-status` is read-only. It reads qBittorrent, Radarr, and Sonarr
through loopback requests made inside their own pods, so it creates no local
listeners and keeps each Arr API key inside its application pod. It summarizes
active, queued, stalled, seeding, and attention-worthy downloads without
changing the clients or their queues.

The download-health launchd job checks the pipeline every 15 minutes. It pauses
torrents when they reach either a 1.0 share ratio or seven seeding days, then
deletes their download data only after neither Sonarr nor Radarr tracks the
torrent. A download with less than 1 MiB of progress for 30 minutes is removed
and blocklisted through its owning Arr application; an untracked stalled
torrent is removed directly. Run `media-download-health-dry-run` to inspect the
current decisions without changing preferences, queues, torrents, or progress
state. Reinstall only this job with:

```bash
mise run //homelab:ansible-configure-media-download-health
```

The normal VPN verification is read-only:

```bash
mise run //homelab:media-vpn-verify
```

Run the tunnel-drop check during a maintenance window. It removes Gluetun's
WireGuard interface, expects qBittorrent egress to fail, and waits up to 180
seconds for automatic recovery:

```bash
mise run //homelab:media-vpn-verify -- --disruptive
```

The benchmark task writes a CSV of qBittorrent download speed, pod CPU and
memory, Colima process use, and Hotspot Shield process use. Capture comparable
30-minute samples under sustained qBittorrent load before and after the
switch:

```bash
VPN_BENCHMARK_PROVIDER=hotspot mise run //homelab:media-vpn-benchmark
VPN_BENCHMARK_PROVIDER=proton mise run //homelab:media-vpn-benchmark
```

### Media automation upgrading

1. Change the pinned image tag in `../kubernetes/apps/media`.
2. Render and review with `mise run //homelab:k3s-render-home-media`.
3. Apply with `mise run //homelab:k3s-deploy-home-media`.

### Media automation caveats

- **Adding a series or film** happens in Sonarr/Radarr's UI (or their APIs);
  everything downstream is automatic. Or skip the UIs entirely: anything
  added to the [Trakt](https://trakt.tv) watchlist lands in the library on
  its own. See the recommendation-loop caveat below.
- **Recommendation loop (Trakt)**: watchlist taps flow into Sonarr/Radarr
  via their native "Trakt User" import lists, and the Jellyfin Trakt plugin
  scrobbles plays back so recommendations improve ([ADR 018](/projects/homelab/adrs/018-trakt-watchlist)).
  Each integration needs a one-time OAuth: in Radarr/Sonarr *Settings →
  Lists*, add "Trakt User", hit "Authenticate with Trakt"; in Jellyfin,
  Plugins → Trakt. Two traps: the list's username must match your profile
  slug exactly. Copy it from your Trakt profile URL and preserve its dashes.
  The `_` variant returns an empty watchlist instead of
  an error; and lists re-fetch at most every 12 hours, with failures
  counting as a sync, so delete + recreate the list to force an immediate
  retry while debugging.
- **qBittorrent bans IPs after five failed logins** for an hour. Scripts
  should try each credential once; if you lock yourself out,
  delete the qBittorrent pod to clear the ban list.
- **First provisioning has no preset password**: qBittorrent's temporary
  first-boot password comes from its logs, so wiping
  `~/.local/share/homelab/k3s/media/qbittorrent/` and re-running provisioning
  is the reset path.
- **New series and films need the right profile.** Recyclarr creates the
  TRaSH quality profiles; pick them (WEB 1080p for TV, HD Bluray + WEB for
  movies) when adding media. Items added before the profiles existed keep
  their old profile until switched manually.
- **Recyclarr sync runs nightly** (`@daily` in-container cron). Manual run:
  `kubectl --context colima-homelab-k3s --namespace media exec
  deployment/recyclarr -- recyclarr sync`.
- **qBittorrent fails closed inside its pod.** Gluetun owns the pod's network
  rules, encrypted DNS, Proton server selection, and dynamic forwarded port.
  Prowlarr's public requests use Gluetun's internal HTTP proxy and fail closed
  with the same tunnel. The host no longer needs an interactive VPN before K3s
  can start. Jellyfin and the management UIs remain available on the LAN and
  tailnet when the Proton tunnel is down.
- **Backups fail closed.** The nightly job verifies the Expansion volume UUID,
  takes online SQLite copies, and sends the live config and staged databases
  to one encrypted restic snapshot. It keeps 7 daily, 4 weekly, and 6 monthly
  snapshots. The restore commands are in
  `../kubernetes/overlays/home-media/backup-media-config.sh`.
- The Compose definitions and old `media-*` tasks remain only as the rollback
  path until the ADR 020 reboot and storage-recovery checks pass.

### Programmable VPN rollback

Do not remove Hotspot Shield during the Proton trial. To return to the
host-wide tunnel, connect Hotspot Shield and verify that the Mac default route
uses a `utun` interface. Check out the last deployed revision before the
Gluetun change, then run `mise run //homelab:ansible-configure-mac` followed by
`mise run //homelab:k3s-deploy-home-media`. The old manifest keeps
qBittorrent at zero replicas until the restored host gate confirms the tunnel.

## Virgin TV 360 automation

The `virgin-tv-remote` workload runs in the home Colima K3s cluster and talks
to Virgin Media's GB cloud API. It does not need to share a LAN with the TV.
The official TV Go app remains the normal remote. This service provides a small
HTTP API for automation, plus a diagnostic web remote. It reports the box
state, current channel, programme, playback position, and the result of recent
scheduled changes. The living-room camera is still the only proof of what the
physical television is displaying.

The service finds named programmes in Virgin's TV guide and changes channel at
the guide's start time. It refreshes today and tomorrow every three hours, so a
broadcaster can move a programme without requiring a configuration change. It
only acts when the box already reports `ONLINE_RUNNING`; it never wakes the box
or television. It sends one channel change per guide event and waits up to 20
seconds for box telemetry to confirm the result. Virgin's command API only
acknowledges receipt, so an `accepted_unconfirmed` result is not proof that the
screen changed.

Schedules live in
`../kubernetes/apps/virgin-tv-remote/schedule.json`. Weekday filters use the configured
`Europe/London` timezone, including daylight-saving changes. For example:

```json
{
  "timezone": "Europe/London",
  "guide_refresh_minutes": 180,
  "grace_minutes": 10,
  "entries": [
    {
      "id": "example-weekday-programme",
      "programme": "Programme name",
      "channel_number": "101",
      "days": ["mon", "tue", "wed", "thu", "fri"],
      "enabled": true
    }
  ]
}
```

`programme` must match the guide title, ignoring case and repeated whitespace.
`channel_number` prevents a programme with the same name on another channel
from matching. Omit `days` to accept every day. Each matching broadcast is an
occurrence, including repeats. A guide refresh is accepted only after all four
six-hour segments for both days succeed. If any segment fails, the controller
keeps its last complete guide and retries after five minutes. A ten-minute
grace period lets a recently restarted controller catch a change it would
otherwise miss.

The controller stores guide event IDs on its persistent volume before sending
a command, giving scheduled changes at-most-once behavior across restarts. A
crash after that checkpoint cannot safely distinguish an unsent command from
one Virgin accepted, so the occurrence is not replayed blindly. On restart its
status becomes `interrupted_unknown`; use the camera or official app to verify
the television in that exceptional case.

The web page is available only through the Mac mini's Tailscale Serve listener
on HTTPS port 8445. A launchd agent maintains a `kubectl port-forward` bound to
`127.0.0.1:30775`; the Kubernetes Service is not a NodePort and is not exposed
to the LAN. The `X-Virgin-TV-Control` request header prevents ordinary
cross-site form submissions, but it is not authentication. Tailscale ACLs are
the authorization boundary.

The initial `VIRGIN_TV_REFRESH_TOKEN` lives in a dedicated Kubernetes Secret,
encrypted at rest by K3s. The client writes every rotated token to its private
persistent volume before continuing, so pod restarts use the newest token
rather than the initial Secret value. Never put either token in Git, shell
arguments, logs, or chat.

Build and commission it with:

```bash
mise //homelab:virgin-tv-image-build
mise //homelab:virgin-tv-image-test
mise //homelab:virgin-tv-lint
mise //homelab:virgin-tv-image-load-home
mise //homelab:virgin-tv-schedule-check
mise //homelab:virgin-tv-secret-install
mise //homelab:k3s-dry-run-home-virgin-tv
mise //homelab:k3s-deploy-home-virgin-tv
mise //homelab:virgin-tv-status
```

After editing the schedule, run `mise //homelab:k3s-deploy-home-virgin-tv`.
Kustomize changes the generated ConfigMap name, which rolls the pod onto the
new schedule. Controller images use a source-content tag rather than a mutable
version tag, so rebuilding the image changes the Deployment revision and an
older locally retained image remains addressable for rollback.

Use `mise //homelab:virgin-tv-restart` to restart the controller and verify it
reconnects with either valid credential source. During commissioning, follow it
with `mise //homelab:virgin-tv-volume-credential-check` to prove the controller
is specifically using the rotated token stored on its persistent volume.

Open `https://robbies-mac-mini.<tailnet-name>.ts.net:8445/` from a device on
the tailnet. No router port or Tailscale Funnel is used. If Virgin invalidates
the session completely, run `mise //homelab:virgin-tv-secret-install` with a
new refresh token, then run `mise //homelab:virgin-tv-restart`. Falling back to
that replacement seed is valid recovery; the separate volume-credential check
should fail until the client rotates and persists a new token.

The host can recover that seed without copying credentials or tokens by hand.
The dedicated Doppler project `virgin-tv` keeps this account outside broader
homelab credential scopes. Store `VIRGIN_TV_USERNAME` and
`VIRGIN_TV_PASSWORD` in its `prd` config through the non-echoing bootstrap
task, then run recovery:

```bash
mise //homelab:virgin-tv-credentials-store
mise //homelab:virgin-tv-session-profile-trust
mise //homelab:virgin-tv-session-recover
```

The bootstrap reads both values without echo, validates them before writing,
and sends each value to Doppler over standard input with interactive mode
disabled. The values therefore do not enter shell history or process arguments.

The command asks `doppler run` to inject only those two secrets into a browser
child process, with Doppler's local fallback cache disabled. It signs in at the
canonical Virgin TV Go origin, accepts credential fields only on HTTPS pages
under `virginmedia.com` or `virginmediao2.co.uk`, waits for TV Go to rotate and
replace the refresh token from the profile's previous value, removes Flutter's
JSON string encoding while preserving the full signed token, pipes it to the
existing Kubernetes Secret installer, and verifies the restarted controller. If
the trusted profile is already authenticated, recovery reads its current token
through a harmless same-origin favicon page without loading TV Go and consuming
the token first. Restored tabs are closed before recovery so repeated runs do
not accumulate TV Go pages in the profile. It does not print the account
password or refresh token or place the account password in Kubernetes. Ambient
credential variables are discarded before Doppler runs.

Virgin can reject a disposable automated browser as an unfamiliar device. The
recovery browser therefore keeps a dedicated profile at
`~/.local/share/hq/virgin-tv-browser-profile`. The script creates that directory
with mode `0700` and refuses symlinks, broad paths such as the home directory,
or an existing profile accessible by another user. The profile contains
sensitive Virgin session cookies and must not be committed, shared, or copied
into unencrypted backups. Override `VIRGIN_TV_BROWSER_PROFILE_DIR` only with a
similarly restricted, dedicated directory. Do not point it at a normal Chrome
profile.

After an account-protection pause has cleared, run the profile-trust task once.
It opens the dedicated profile in ordinary Chrome without Playwright and
without injecting the Doppler credentials. Sign in manually, confirm TV Go has
loaded, and close that dedicated browser before running recovery. Later
recoveries reuse its device identity and session cookies. The trust task refuses
Playwright's Chrome for Testing because it cannot establish the ordinary-browser
device identity this step is meant to create; install Chrome, Edge, Brave, or
Chromium first if none is available.

The browser is headed by default so the dedicated profile can be trusted once
and an unexpected verification, MFA prompt, or CAPTCHA can be completed before
the three-minute timeout. If Virgin shows its account-protection pause, stop
retrying and wait before using the same profile again. Set
`VIRGIN_TV_BROWSER_HEADLESS=true` only after confirming the established profile
does not need interaction. Override `VIRGIN_TV_DOPPLER_PROJECT` or
`VIRGIN_TV_DOPPLER_CONFIG` only when intentionally testing another scoped
config.

Run `mise //homelab:virgin-tv-session-browser-install` once if neither a local
Chrome/Chromium executable nor an existing Playwright Chromium is available.
The executing Mac user must already have access to the dedicated config. For
unattended recovery, use a read-only Doppler service token scoped to that one
config; do not reuse a personal or broader production token.

## SilverBullet on the Mac mini

SilverBullet (ADR 014) runs on the hub as the human-facing notes application.
It shares a private Git-backed Markdown space at `~/knowledge` with Basic
Memory. A launchd agent keeps it running across reboots and crashes.

SilverBullet uses host port **3001** because AdGuard Home occupies port 3000
on the Mac mini. AdGuard's macOS network extension intercepts browser HTTPS
traffic before Docker's port mapping can reach it.

### SilverBullet one-time bootstrap

Run on the hub with mise installed, Homebrew available, and colima running
(set up by the Jellyfin bootstrap):

```bash
mise run //homelab:sb-bootstrap
```

The bootstrap will:

1. Create a `.env` from the example template if one does not exist.
2. Initialise a private Git repository at `~/knowledge` if one does not exist.
3. Install and start a launchd agent.
4. Bring up the Docker Compose stack.

Edit `SB_USER` in the `.env` file before the second run:

```bash
printf 'SB_USER=%s:%s\n' "$(whoami)" "$(openssl rand -base64 18)" >> ../shell/apps/mac-mini/silverbullet/.env
```

### SilverBullet Tailscale Serve

After bootstrap, Tailscale Serve is managed automatically by a launchd agent
(`homelab.tailscale-serve`). It verifies every 5 minutes that port 3001 is
served and re-applies if overwritten by another Tailscale serve/funnel
invocation (e.g. t3-code preview agents).

```bash
# Check current status
tailscale serve status

# Manually re-apply if needed
tailscale serve --bg 3001
```

This provides HTTPS access at `https://<machine-name>.ts.net/` from any
device on the tailnet. Do not use Funnel or expose the port to the LAN.

### SilverBullet day-to-day

```bash
mise run //homelab:sb-status
mise run //homelab:sb-logs
mise run //homelab:sb-restart
mise run //homelab:sb-verify
```

### SilverBullet upgrading

1. Bump `SB_VERSION` in `.env` (or leave as `:latest`).
2. `mise run //homelab:sb-pull`

### SilverBullet caveats

- **Port 3000 is unavailable.** AdGuard Home natively occupies port 3000
  with a macOS network extension that intercepts browser traffic. Use
  port 3001 (or any other free port) for SilverBullet.
- **Shell backend is disabled.** The ADR disables `SB_SHELL_BACKEND` because
  t3-code agents already provide the automation layer. If you need shell
  commands from within SilverBullet, change `SB_SHELL_BACKEND` in the
  compose file, but review the security implications first.
- **Authentication is enabled** as defence in depth. The `SB_USER`
  credentials are required for browser and API access.
- **SilverBullet listens on localhost only.** The Docker compose file binds
  `127.0.0.1`. Remote access goes through Tailscale Serve, not direct
  port exposure.
- **SilverBullet health is watched too.** The media-automation keep-running
  agent reports the SilverBullet container's Docker health as a Netdata gauge,
  and the shared
  [`media_automation.conf`](../shell/apps/mac-mini/netdata/health.d/media_automation.conf)
  alarm file raises a Slack alert if it stays unhealthy or exits.

## Basic Memory on the Mac mini

Basic Memory (ADR 014) is the agent-facing knowledge engine. It runs as a
host-level Python CLI, no Docker, no launchd agent. The MCP server is
launched on demand by each t3-code agent.

### Basic Memory one-time bootstrap

```bash
mise run //homelab:bm-bootstrap
```

This installs `uv`, the `basic-memory` CLI, and registers `~/knowledge`
as the default project.

### Basic Memory day-to-day

```bash
mise run //homelab:bm-status      # sync status between files and index
mise run //homelab:bm-reset       # rebuild index from Markdown files
```

### Connecting agents

After bootstrap, connect each t3-code agent to the MCP server:

**Claude Code:**

```bash
claude mcp add basic-memory -- bm mcp --project knowledge
```

**Codex** (add to `~/.codex/config.toml`):

```toml
[mcp_servers.basic-memory]
command = "bm"
args = ["mcp", "--project", "knowledge"]
```

**opencode** (add to `~/.config/opencode/config.json`):

```json
{
  "mcp": {
    "basic-memory": {
      "command": "bm",
      "args": ["mcp", "--project", "knowledge"]
    }
  }
}
```

### Basic Memory caveats

- **No persistent daemon.** The MCP server launches on demand; there is
  nothing to monitor or restart.
- **SQLite index is disposable.** Run `bm reset` to rebuild from files.
  The database lives at `~/.basic-memory/` outside the Git repository.
- **Shared space with SilverBullet.** Both tools index the same
  `~/knowledge` Markdown files. Changes through either interface are
  visible to the other after the file watcher syncs.
- **Manual reindex needed for CLI use.** The file watcher only runs when
  the MCP server is active. For `bm tool search-notes` from the terminal,
  run `bm reindex` after adding or editing notes outside of MCP. Use
  `bm reset` only to rebuild from scratch (drops and recreates all tables).
