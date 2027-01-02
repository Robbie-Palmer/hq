# Ansible migration bridge

This directory implements the host-side bridge from
[ADR 019](../ui/content/projects/homelab/adrs/019-ansible-k3s-migration-bridge.mdx).
It inventories the configured hosts, gathers facts, configures native Mac
services, prepares an isolated K3s server, and checks fleet health. It does not
configure workloads.

Ansible Core is pinned in `ansible/mise.toml`. Run these commands from the
repository root. The existing `//homelab:ansible-*` commands forward to the
same tasks. The inventory lives in `ansible/inventories/homelab`. If you use
local host variables or group overrides, move them from `homelab/ansible/inventory`
to the corresponding ignored paths under the new inventory before operating
the fleet. Let Ansible rebuild its local facts cache.

```bash
mise run //ansible:inventory
mise run //ansible:syntax
mise run //ansible:lint
mise run //ansible:test
mise run //ansible:facts
mise run //ansible:discover-pi
mise run //ansible:verify
mise run //ansible:bootstrap-vector-controller-identity
mise run //ansible:check-pi
mise run //ansible:configure-pi
mise run //ansible:check-mac
mise run //ansible:configure-mac
mise run //ansible:verify-ente-fail-closed
```

The facts and verification playbooks only read remote state. They connect to
one host at a time. Ansible runs locally on the Mac mini. The Pi uses SSH
through its MagicDNS name. Test Tailscale SSH before the first Ansible run:

```bash
tailscale ssh pi@raspberrypi.tailaa0e46.ts.net true
```

Run the complete helper suite on macOS. It exercises the native SQLite CLI
and BSD file utilities used by the Mac maintenance jobs.

The inventory keeps normal SSH host-key checking enabled. Accept each Linux
host key with a direct `ssh` connection after the Tailscale SSH test confirms
the node identity. Do not disable host-key checking to skip this step.

The Pi discovery command prints its operating system, SD-card and boot mounts,
relevant package versions, matching systemd units, and CUPS queues. It does not
read service configuration files, which may contain credentials.
The dated findings live in
[`hosts/raspberry-pi/README.md`](../homelab/hosts/raspberry-pi/README.md).

## Vector update controller

The `vector_update_controller` role installs a root-owned systemd timer on the
Raspberry Pi. Every 15 minutes, with up to two minutes of jitter, it fetches
the public `main` branch without a GitHub credential and compares the newest
commit that touched a path in `vector-development-update-paths.txt` with the
last successful update. It does not run a GitHub Actions runner and accepts no
inbound webhook.

Before starting a rebuild and again immediately before requesting the reboot,
the controller checks for every emulator configured in Vector's Steam library.
If a game is running, it records the update as pending and retries on a later
timer run without interrupting the gaming session. The second check covers a
game launched while a NixOS generation is being built.

The reconciler is a checked-in Python program. Pydantic validates its settings
and state model, and it writes `state.json` atomically. The shell apply program
only sequences the existing wake, rebuild, reboot, and health commands. TCP
probing and Wake-on-LAN packet construction live in a separate tested Python
helper; neither shell program contains an embedded Python heredoc.

The activation manifest is the safety switch. Until that file exists on the
remote `main` branch, polling records an `inactive` state and makes no change to
Vector. A relevant commit is not recorded as successful until the Pi has woken
and unlocked Vector, staged it as the next boot generation, rebooted it,
unlocked it again, verified the exact NixOS configuration revision, and passed
the full health check. Staging before reboot keeps a driver update from mixing
new NVIDIA userspace with the running old kernel module. A failed attempt
remains eligible for the next timer run. TCP probes cannot distinguish a
powered-off machine from one that is booting, so the controller treats an
unreachable initial state as unknown. It leaves Vector awake after the update
rather than risk shutting down a machine that was already running.

Renovate's Nix manager and lock-file maintenance own routine package revision
updates. The controller deploys the committed lock after it reaches `main`; it
does not create an unreviewed lock during deployment.

For a first installation or replacement Pi, bootstrap the identity before
configuring the controller:

```bash
mise run //ansible:bootstrap-vector-controller-identity
```

The playbook prints only the public key. Pin that exact key in
`vector_update_controller_public_key` and Vector's `operatorKeys`, deploy the
updated NixOS configuration to Vector, then continue. The controller role
refuses to install or enable the timer until the bootstrapped key matches both
checked-in pins.

Preview and apply the controller, then create the config-scoped, read-only
Doppler token through the authenticated workstation:

```bash
mise run //ansible:check-pi
mise run //ansible:configure-pi
mise run //homelab:vector-update-controller-credentials
```

The credential installer waits for any active reconciliation, sends the token
over SSH standard input, stores it at mode `0600`, and revokes the previous
controller token only after installation.
The Pi also uses a dedicated root-only SSH key pinned in the Vector NixOS and
initrd configurations. Normal and initrd SSH host keys remain pinned. The
controller reaches Vector over the home LAN, so it does not depend on an
interactive Tailscale SSH session or grant a GitHub runner access to the
tailnet.

The fleet verification reports the timer, credential permissions, state-file
permissions, and reconciler status without reading or printing the credential.
For a local pre-merge test, supply a clean temporary Git worktree directly to
the root-only reconciler with `--source-directory` and `--force`; do not point
the timer at an unreviewed branch.

`ansible-check-mac` previews the permanent Mac host changes. The apply command
installs the pinned Ente CLI, wrappers, launchd jobs, and Netdata alarms. It
does not start an export or a worktree cleanup. The Ente job retains its 03:00
schedule.

The role uses the live system inspected on 2026-09-03. The CLI credentials stay
in `~/.ente/ente-cli.db`, mode `0600`, and never enter Ansible output. The
wrapper verifies the 10 TB volume by UUID before calling `ente export`. It uses
an atomic process lock, caps each run at 30 minutes, and writes non-secret
success and failure timestamps. The health job sends mount, freshness, and
last-run gauges to Netdata once per minute.

The `ente_export` role is temporary. Delete it after the export schedule,
mount guard, runtime watchdog, and monitoring are owned by a K3s CronJob or
another checked-in host configuration and the launchd jobs have been retired.

## T3 worktree cleanup

The `t3_worktree_cleanup` role installs a daily 04:30 LaunchAgent. It reads
T3's local SQLite projection and considers only worktrees for threads that
were deleted, archived, or settled for at least 21 days. It skips pinned
threads, active provider sessions, provider threads with pending background
work, pending approvals, pending user input, Git index locks, and worktrees
referenced by a running process. Stale `todo_list` nodes do not block cleanup.
An unknown database schema stops the entire run. The Bash script handles
orchestration only. Ansible installs its SQLite queries as separate `.sql`
files under `~/.local/share/homelab/t3-worktree-cleanup/sql`.

Clean worktrees are removed with `git worktree remove`. Before removing a
dirty worktree, the script stashes tracked and untracked files and copies the
stash commit to `refs/t3-worktree-archive/<thread>/stash-<timestamp>`. A
detached HEAD is saved as
`refs/t3-worktree-archive/<thread>/head-<timestamp>`. Existing branches are
never deleted. Ignored dependency and build output is intentionally omitted
from recovery refs.

Inspect the exact candidates before a manual cleanup:

```bash
mise run //homelab:t3-worktree-cleanup-dry-run
mise run //homelab:t3-worktree-cleanup
```

The LaunchAgent writes to
`~/Library/Logs/homelab/t3-worktree-cleanup.log`. Ansible installs and reloads
the job but never invokes a cleanup during configuration.

For a worktree that had a branch, recover archived changes by recreating the
checkout from that retained branch and applying its archive ref:

```bash
git for-each-ref --format='%(refname)' refs/t3-worktree-archive/<thread-id>/
git worktree add ~/.t3/worktrees/recovered/<thread-id> <retained-branch>
git -C ~/.t3/worktrees/recovered/<thread-id> stash apply \
  refs/t3-worktree-archive/<thread-id>/stash-<timestamp>
```

For a detached worktree, recreate it directly from the archived HEAD ref. If
it also had dirty changes, apply the corresponding stash ref afterward:

```bash
git worktree add --detach ~/.t3/worktrees/recovered/<thread-id> \
  refs/t3-worktree-archive/<thread-id>/head-<timestamp>
```

The verification playbook reads marker metadata only. Normal and verbose
Ansible output does not print the launchd job, mount table, or marker path.

## Isolated K3s profile

The Mac role owns the `homelab-k3s` Colima profile. The existing Compose
services remain on Colima's `default` profile. The role never stops or edits
that default VM.

The pilot profile pins Colima 0.10.3, Lima 2.2.0, and K3s
`v1.36.4+k3s1`. It has 2 CPUs, 4 GiB of memory, and a 60 GiB VM disk. It
mounts `~/.local/share/homelab/k3s/t3-code` at `/srv/t3-code`, the durable
media configuration at `/srv/homelab-media`, and the Expansion disk at
`/srv/expansion`. All three mounts are writable. Only pods with a matching
persistent-volume claim receive the media paths. K3s encrypts Secret data at
rest and registers the node with the `home`, `agent-workspace`, and
`storage-media` labels.

Before creating media directories, the role requires the Expansion disk's
configured volume UUID. It also installs the media VPN gate and backup script
under `~/.local/bin` with their launchd definitions. Neither job executes code
from a repository checkout.

The profile does not activate its Docker or Kubernetes context globally.
Repository commands address the `colima-homelab-k3s` context explicitly. A
LaunchAgent runs Colima in foreground mode and restarts it if it exits. The
agent starts when the Mac user session starts, but its wrapper waits until the
default route uses a VPN tunnel before it starts K3s. A Mac reboot test remains
part of ADR 020 because a LaunchAgent cannot run before login.

Changing the profile config, wrapper, or plist restarts only the isolated
pilot. The role is temporary. Delete it after nix-darwin or another checked-in
host configuration owns this profile, or if the K3s pilot is abandoned.

Colima documents named profiles and its YAML paths in its
[configuration reference](https://github.com/abiosoft/colima/blob/main/skills/references/configuration.md).
K3s documents that server nodes accept
[`--node-label`](https://docs.k3s.io/cli/agent#node-labels-and-taints-for-agents)
at registration.

## ADR 019 acceptance run

Run these commands from a clean checkout on the Mac mini:

```bash
mise run //ansible:check-mac
mise run //ansible:configure-mac
mise run //ansible:configure-mac
mise run //ansible:verify-ente-fail-closed
mise run //ansible:verify
```

The second configuration run must report `changed=0`. The fail-closed test
uses disposable directories and dummy configuration to exercise the absent
volume guard and the runtime limit. Its timeout fixture ignores inherited
`SIGALRM`, proving that the parent watchdog terminates the export. The test
neither unmounts the photo disk nor starts a real export.

Before changing ADR 019 to Accepted, run the two verification playbooks in
verbose mode and inspect the output for account identifiers, tokens, and
credentials:

```bash
mise run //ansible:verify-ente-fail-closed -- -vvv
mise run //ansible:verify -- -vvv
```

Do not save that verbose output in the repository.
