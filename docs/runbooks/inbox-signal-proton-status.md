# Check Proton INBOX counts from Vector T3 Code

The T3 workspace can request total and unread counts for one approved Proton
INBOX. The host issues only `STATUS INBOX (MESSAGES UNSEEN)` after authentication.
It never opens a mailbox, fetches messages, changes flags or uses SMTP.

The Vector T3 container mounts the root-owned directory
`/run/vector-inbox-signal` read-only. The Unix socket `status.sock` accepts one
`INBOX-COUNTS/1` line followed by EOF. The host runs a short-lived handler as
`robbie` and returns two counts or a fixed error. It accepts no mailbox names,
addresses, commands or destinations from the caller. Bridge stays on host
loopback. Keep its ports, credentials and operator tools outside the pod.

**Access covers the workspace.** Once provisioned, every process with
socket access as the `t3code` group can request counts without a new operator
session. The CLI flag prevents accidental queries. It does not provide
per-agent authorization. A Bridge password could allow other operations if
exposed, so only the fixed host handler gets it.

Vector stores the login and verified public certificate encrypted with the
systemd host key under `/var/lib/vector-inbox-signal`. Each accepted connection
gets a private, read-only systemd credential directory. The service manager
removes the decrypted files when that instance exits. Access survives logout
and normal reboots while Bridge stays authenticated and the host key, password
and certificate remain valid. A host administrator can decrypt these files.

## Verify without mail

Run the following in a checkout with OpenSSL and an IMAP-capable curl.

```sh
mise //packages/inbox-signal-data:check
mise //homelab:nix-flake-check
mise //homelab:k3s-test-remote
```

Tests use temporary credentials, a Unix socket and a synthetic IMAP server on
an ephemeral loopback port. They check the command sequence, missing STARTTLS,
certificate and pin mismatches, and rejection of unexpected requests and replies.
The manifest test checks that only the Vector T3 container gets the mount.

## Roll out in order

Use the authorized infrastructure workstation. The rebuild stages the whole
tracked homelab tree. Check that the candidate includes the current
`vector-proton-bridge` service, its operator tooling and the new socket module
and handler. If the Bridge changes are in a separate checkout, combine the
reviewed changes in an isolated deployment tree before rebuilding. Check
that `git ls-files` includes the new module and handler. Reproduce the
current system store path with the baseline and its deployed revision,
then inspect the candidate closure diff and dry activation. An older
configuration can remove the running Bridge.

The general Vector health script reads Kubernetes Secrets. For a deployment
without Secret access, skip that script and use the scoped checks below.

```sh
VECTOR_DEVELOPMENT_SKIP_HEALTH=1 mise //homelab:vector-rebuild
```

Confirm that Bridge remains active with both listeners on loopback only,
`vector-inbox-signal.socket` is listening and the socket is owned by
`root:t3code` with mode `0660` on the host.
K3s creates the mount directory if it is missing, so the workspace can start
while the Inbox Signal socket is unavailable. Dry-run and apply the Vector
overlay during a T3 maintenance window. The deployment recreates the workspace
pod.

```sh
mise //homelab:k3s-dry-run-vector
cd homelab
export KUBECONFIG="${VECTOR_DEVELOPMENT_KUBECONFIG:-$PWD/.kube/vector-development.yaml}"
mise exec -- kubectl --context vector-development diff --server-side -k ../kubernetes/overlays/vector-development
```

Exit status 1 from `diff` indicates changes. Review the diff for unrelated
changes. From the same directory, proceed only when the idle check succeeds.

```sh
mise exec -- kubectl --context vector-development -n t3-code exec -i deployment/t3-code \
  -c t3-code -- node --input-type=module - <scripts/check-t3-idle.mjs >/dev/null 2>&1 &&
  mise //homelab:k3s-deploy-vector &&
  mise exec -- kubectl --context vector-development -n t3-code rollout status deployment/t3-code --timeout=180s
```

Check for the socket in the T3 container with
`test -S /run/vector-inbox-signal/status.sock`. This check sends no request.

## Provision persistent access on the host

1. Start a private operator session as `robbie` on `vector-development`
   and keep it open so that `/run/user/1000` remains available. Confirm that
   the existing `vector-proton-bridge` service is authenticated. Keep shell
   tracing, session recording and protocol debugging off.
2. Have the host credential provider create `/run/user/1000/inbox-signal`
   under the operator's private runtime directory with mode `0700`. Provision
   two operator-owned regular files there with mode `0600` and one link each.
   Avoid persistent plaintext copies and symlinks. Never use the shared socket directory.
   - Put the independently verified Bridge **public leaf certificate** in
     `bridge.pem` as PEM. Verify its fingerprint through the trusted operator
     installation and confirm it covers `127.0.0.1`. Vector's certificate
     has an IP subject alternative name and does not cover `localhost`.
     Never export a private key or trust a certificate based only on the
     listening socket.
   - Put a single `machine 127.0.0.1` entry in `bridge.netrc` with the Bridge
     IMAP login and Bridge-generated password for the approved account. Use
     the host secret store directly. Never use the Proton account password,
     pass credentials in arguments or environment variables, or paste them into
     a terminal, agent session or repository.
3. Keep the files inaccessible to agents. No cluster secret or port forwarding
   is needed. A running Bridge alone does not provision these files.
   The `proton-agent` Pass login does not grant mailbox access. Use only
   explicit, approved references to the Bridge login and trusted certificate.
   Do not enumerate the vault or extract credentials from Bridge state.

### Obtain the inputs from the signed-in Bridge

This is the operator-assisted procedure verified on Vector. It requires
operator approval for a brief Bridge interruption and persistent access.
The socket service never starts the Bridge CLI or provisions itself.

1. Before interrupting Bridge, check that T3 has the socket, the approved
   client and the validator below. Check for active IMAP and SMTP clients.
   Defer the interruption if either port has an established client.
2. In a private host process as `robbie`, open an unauthenticated STARTTLS
   connection to `127.0.0.1:1143`. Use the ephemeral client port to identify
   the exact accepted connection with `ss -Hntpe`. Require one server peer
   owned by UID 1000 in `/system.slice/vector-proton-bridge.service`. Resolve
   its PID's executable and compare it with the resolved Nix store path of
   `/etc/profiles/per-user/robbie/bin/protonmail-bridge`. Check ownership
   again at STARTTLS. Validate the public leaf's self-signature, dates and IP
   identity, then verify a fresh TLS connection using that leaf as trust anchor.
3. Keep service control separate from the operator process. Arrange for
   the administrator session to restart Bridge on failure or disconnect.
   Stop `vector-proton-bridge` and confirm it is inactive. Only then use
   the existing `proton-bridge-session login` launcher with a private,
   unrecorded pseudo-terminal. Require the existing keyring credential.
   Never start a second instance against the same profile.
4. The host process must consume all [Bridge CLI](https://proton.me/support/bridge-cli-guide)
   output privately. Do not run `info` in a visible terminal. Require a single
   connected account in combined mode from `list`, then use `info 0` for its
   generated IMAP settings. Reject ambiguous results, other endpoints,
   missing credentials or a security mode other than STARTTLS. Exit the CLI
   without changing accounts or settings. Keep the login in host memory.
5. Restart the service, confirm both ports are loopback-only and verify
   the same leaf against the restored service. Only now create the private
   files above, using exclusive creation. Abort if the directory already
   exists. Bound the lifetime with a timeout and remove the files on
   success, error or disconnect.
6. During that window, run the reviewed
   [installer](../../homelab/scripts/install-vector-inbox-signal-credentials.sh)
   on Vector through the existing administrative deployment connection. Run
   it with Bash on the host. Only the script travels over SSH. The installer
   reads the inputs as `robbie`, encrypts each with `systemd-creds`, compares
   a local decryption with the input, then publishes both files together.
   It refuses to replace an existing directory.
7. Remove the operator's temporary inputs before testing. Confirm the
   persistent directory is root-owned with mode `0700` and both encrypted
   files are root-owned with mode `0600`. Run the validator below and
   confirm the handler has exited. No Kubernetes Secret or pod change is
   needed for provisioning or rotation.

## Request counts from T3 Code

In a checkout containing this client, agents can run
`mise --quiet //packages/inbox-signal-data:proton:status -- --live-status`
inside Vector T3 Code. Capture stdout privately. For a health check, run
this from the workspace root. Only the verdict reaches the terminal.

```sh
node <<'JS'
const { spawnSync } = require("node:child_process");
const result = spawnSync("mise", [
  "--quiet", "//packages/inbox-signal-data:proton:status", "--", "--live-status"
], { encoding: "utf8", timeout: 40000, maxBuffer: 4096 });
let ok = false;
try {
  const data = JSON.parse(result.stdout);
  ok = result.status === 0 && Object.keys(data).length === 3 &&
    data.provider === "proton_bridge" &&
    Number.isInteger(data.messages) && Number.isInteger(data.unseen) &&
    data.unseen >= 0 && data.unseen <= data.messages && data.messages <= 0xffffffff;
} catch {}
console.log(ok ? "PASS" : "FAIL");
process.exitCode = ok ? 0 : 1;
JS
```

Without the exact opt-in the command exits before connecting. The host connects
directly to `127.0.0.1:1143` and requires STARTTLS, certificate validation and a
matching public key pin. Successful output is one JSON object, shown here with
synthetic values.

```json
{"provider":"proton_bridge","messages":9,"unseen":3}
```

Keep the counts transient. Do not pipe them into logs, telemetry or an archive.

## Troubleshoot and disconnect

An error exits nonzero. `live_status_opt_in_required` means the arguments did
not match. For `bridge_status_unavailable`, check the mount, socket unit,
Bridge health, private file modes, credential validity and certificate rotation
locally. Replace a rotated certificate through the same trusted channel.
Never disable TLS verification or turn on verbose logging.

To revoke access, stop `vector-inbox-signal.socket` on Vector. Let existing
instances exit (bounded to 25 seconds), then remove only `bridge.netrc.cred`
and `bridge.pem.cred` from `/var/lib/vector-inbox-signal` and remove the empty
directory. Confirm no credential copies remain. Stopping the socket alone
lasts only until the unit is started again. If exposed, rotate the Bridge
login as well. To re-enable, provision fresh inputs and start the socket
before running the installer. For a full rollback, remove the volume and
mount from the Vector overlay and redeploy it before removing the host
module and rebuilding. Leave Bridge unchanged.

The [private mail lifecycle ADR](../../ui/content/projects/inbox-signal/adrs/000-private-mail-data-lifecycle.mdx)
requires a store inventory and a successful isolated synthetic lifecycle
rehearsal before importing private mail. These transport tests do not satisfy
that gate. Access to message-level inventory needs separate scoped grants
and account authorization.

## Readiness for private ingestion

The [store inventory](../../packages/inbox-signal-data/src/store-inventory.ts)
defines the expected controls for database tables, object classes, backups,
DVC copies, observability, application reads and the Vector credentials.
The package check compares the inventory with all journaled migrations and
object expiry rules. Its offline envelope rehearsal uses synthetic data,
Web Crypto and an in-memory bucket. It checks rewrapping, recovery with the
new key, account binding and repeatable purge verification.

Keep private ingestion disabled. Production PostgreSQL now enforces the
restricted audit event format. The [lifecycle runbook](inbox-signal-lifecycle.md)
records verified storage controls and the remaining service, authorization
and deployment work. The count socket still has no message-read capability.

## Verify a Mac running Proton Mail Bridge

Run these commands on the Mac with the desktop Bridge app. They do not
contact Vector or require the status socket. The [Mac preflight](../../packages/inbox-signal-data/scripts/production/mac-bridge.ts)
uses an unauthenticated IMAP STARTTLS handshake. It matches both ends of
the loopback connection with lsof, verifies the running peer against Proton's
Apple signing identity and checks the certificate validity and loopback IP.
It never changes Keychain trust. It prints only PASS or FAIL.

```sh
mise //packages/inbox-signal-data:proton:mac -- --preflight
```

For an authorized live check, use the Mac Bridge account's IMAP settings
to create one login named `Proton Mail Bridge Mac` in the `Agent access`
vault. Put the Bridge username in the username field and its generated
password in the password field. Keep the Proton account password out of
this entry. Check vault membership first. Any other agent with read
access to this vault could use the credential outside the status adapter.
Keep it out of chat, terminal commands, configuration files and logs.

The [status command](../../packages/inbox-signal-data/scripts/production/mac-status.ts)
requires the local Homebrew proton-agent and pass-cli. It repeats the
preflight, checks for exactly one matching login and asks the agent
to deliver the fields to a short-lived child. It checks the TLS peer
against the exact certificate before login, requests the INBOX aggregate
status once and validates it in memory. It never selects the mailbox,
fetches messages, uses SMTP or prints counts.

```sh
mise //packages/inbox-signal-data:proton:mac -- --live-status
```

Preflight success alone establishes local Bridge identity and transport.
A login or certificate change requires another authorized check. Remove
the vault item and revoke the Bridge-generated password on the Mac to
retire this access. Keep private ingestion disabled.
