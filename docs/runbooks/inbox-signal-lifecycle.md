# Inbox Signal synthetic lifecycle rehearsal

Run this on a trusted infrastructure workstation. Keep private ingestion
disabled. The rehearsal generates every input and never connects to a
mailbox. It takes no message, account, bucket, database URL or key arguments.
Do not copy infrastructure credentials into Vector or T3.

## Verify the isolated stores

The [Inbox Signal Terraform root](../../infra/inbox-signal/README.md) owns
the production and rehearsal stores in a dedicated workspace. The rehearsal
Neon project and R2 bucket are both named `inbox-signal-rehearsal`. The
project has six hours of history and an empty `synthetic-base` branch.
Keep the rehearsal bucket private and unlocked so synthetic purges run
immediately. Never bind it to a public domain, production Worker or mailbox.

Run `mise //infra/inbox-signal:plan` and require a clean full plan before
the rehearsal. Use the root's recovery instructions if state is missing.

## Run and verify

Use the repo toolchain and DVC 3.67.1 at `~/.local/bin/dvc`. The standard tasks exercise
DVC with a temporary repository, two independent caches and a filesystem
remote. The package tests mock DVC and never contact the cloud.

```sh
mise //packages/inbox-signal-data:check
mise //packages/inbox-signal-data:lifecycle:local
mise //packages/inbox-signal-data:lifecycle:cloud
```

Local mode uses PGlite snapshots and an in-memory bucket. Cloud mode uses
the account in the local public-platform Terraform inputs and three scoped
variables from `personal-site/dev_infra` through Doppler. The provider tokens
may have wider infrastructure privileges. Only run reviewed code. The runner
checks R2 public domains, Neon organization, history, base, branch, endpoint
and database identity. It applies the migration journal only to an empty
fixture child.

The [runner](../../packages/inbox-signal-data/scripts/rehearsal/lifecycle.ts)
exercises two threaded messages, duplicate delivery, text and binary
attachments, evidence, action replay, a retained document, an evaluation
sample, export and temporary work. It encrypts before upload, verifies stored
bytes and metadata, rewraps each key and checks decryption after rotation.
The provider, derived facts and diagnostic stream are simulated. The
[request cache](../../packages/inbox-signal-data/src/archive-access.ts)
checks the catalogue on every read, including cache hits. Pending deletion
blocks reads. Restoration permits a fresh read. The rehearsal also advances
a synthetic clock to the temporary object deadline and verifies explicit
deletion by both lookup and listing.
The provider deletion must leave archive evidence readable. The second
message goes through archive recovery, a new request with a one-second
deadline, a separate approval and explicit purge. The fixture manifest binds
the operation to its object versions and deadline. The runner drops the
acknowledgement after the first successful deletion and retries under the
same manifest. The surviving message serves as a control.

Cloud mode records a pre-purge PostgreSQL WAL position, restores a new Neon
branch at that position after deletion, checks relationships and envelopes,
then reapplies the purge before discarding the branch. This checks metadata
recovery. It cannot recover deleted R2 ciphertext. Cleanup verifies exact
object absence by lookup and listing and verifies branch removal through
the Neon API before printing a JSON receipt.

A nonzero exit or missing receipt means the rehearsal is incomplete. Do not
paste provider responses, query logs, plans or environment variables into
tickets. Preserve only the content-free receipt. After a forced termination,
check for leftover `restore-` and `fixture-` children in this project. The
restore child expires after one hour. The fixture parent needs explicit
cleanup. Confirm run ownership and inactivity before removing an orphan,
child first. Never delete the base. Inspect only this bucket for remaining
synthetic objects and remove only verified orphan keys. Check the local
private temporary directory for an abandoned DVC repository. Never run
garbage collection against a shared remote. To retire the two persistent
resources, review a separate Terraform change with their destroy protections
and retention obligations in view.

### Isolated R2 remote for DVC

Use `mise run --raw //packages/inbox-signal-data:lifecycle:cloud:dvc` only through
an approved credential launcher on the trusted workstation. Install the
package dependencies first. The launcher must supply a short-lived S3
credential for the rehearsal bucket only as a JSON object with fields
`accessKeyId` and `secretAccessKey` through a private stdin pipe. Never
paste it, store it on disk or pass it in arguments. Revoke it in the
launcher's cleanup handler and verify revocation even on failure.

The remote is fixed to a newly generated `dvc-rehearsal/` subdirectory
in the private rehearsal bucket. The runner verifies that prefix is empty,
uploads encrypted sample bytes, verifies them independently through the
R2 API, pulls into a second cache and checks remote garbage collection by
lookup and listing. A failed run cannot issue a receipt. Inspect abandoned
prefixes after a forced termination. Do not run GC on a shared prefix.
Only a `cloud-dvc` receipt establishes this remote test passed.

## Evidence and limits

The 2027-01-01 rehearsal passed with the private R2 DVC remote and both
managed test caches. DVC pulled the encrypted sample into the second
cache. After garbage collection, both caches were empty and the object
was absent by direct R2 lookup and listing. Independent checks confirmed
an empty rehearsal bucket and only the synthetic base branch in Neon.
The temporary bucket credential had a ten-minute expiry. The launcher
revoked it after the run and a separate token inventory check confirmed
its absence.

This evidence covers the isolated rehearsal remote and its two caches.
Keep private samples disabled until their actual remote and every managed
cache pass the same checks.
The synthetic runner never grants production access. Production checks
run separately on the infrastructure workstation.

```json
{
  "operation": "36ef32fe-96c7-4b96-a2ef-1474ff78b351",
  "completedAt": "2027-01-01T21:53:29.117Z",
  "mode": "cloud-dvc",
  "synthetic": "passed",
  "schema": "0001_enforce_content_free_audit_events",
  "envelope": 1,
  "productionControls": "unverified",
  "privateIngestionAllowed": false
}
```

## Production controls

The [production Terraform declarations](../../infra/inbox-signal/production.tf)
describe the dedicated Neon project and private R2 bucket named
`inbox-signal-production`. The production database is
`inbox_signal_production` on the `production` branch. The owner login is for
schema administration on the trusted workstation. Never give that role to
the Worker, provider adapters, general CI or the Vector pod.

Use these read-only checks after a change. The first checks R2 domains and
policies, Neon history, the migration journal and audit enforcement. The
second checks config metadata and the key name without fetching its value.
The third bundles the Worker locally without publishing it. The fourth
checks the live Worker settings and requires an empty trigger list.
The final check reads only the synthetic operations records and lists
temporary keys. It rejects unknown fields, incomplete listings, expired
diagnostics or missing recent telemetry. Run it after a canary while the
30-day telemetry window is open.

```sh
mise //packages/inbox-signal-data:production:verify
mise //packages/inbox-signal-data:production:key:verify
mise //packages/inbox-signal-data:production:worker:check
mise //packages/inbox-signal-data:production:worker:verify
mise //packages/inbox-signal-data:production:diagnostics:verify
```

Verified on 2027-01-01 against production.

| Control | Evidence |
| --- | --- |
| Neon | Six hours of history and both journaled migrations on the expected branch |
| Audit | Validated content constraint and active update, delete and truncate rejection triggers |
| Bucket access | Managed public endpoint disabled and no custom domains |
| Raw MIME and retained documents | Seven-day locks and no automatic expiry |
| Ordinary attachments | No automatic expiry |
| Evaluation samples | 180-day expiry |
| Temporary work and exports | One-day expiry |
| Operations prefixes | Logs and traces expire after 14 days, aggregate telemetry after 30 and receipts after 400 |
| Key storage | Dedicated non-inheriting production config with a masked v1 key. No deployment token in that config |

The [R2 policy](../../packages/inbox-signal-data/scripts/production/policy.ts)
is managed through the Cloudflare API because this Terraform root uses
provider v4. A Terraform plan alone cannot detect policy drift. The verifier
compares the complete rule sets, including the multipart abort rule.
Lifecycle rules are backstops. Actual removal still needs explicit deletion
and verification. The operations prefixes establish storage limits only.
They do not prove how a deployed service emits or retains diagnostics.

The [audit migration](../../packages/inbox-signal-data/drizzle/0001_enforce_content_free_audit_events.sql)
requires a fixed event category, actor class, subject class, empty payload
and an event-local ID and digest. Generate a fresh random event ID for every
entry. Never reuse an account, message or operation identifier. Existing
incompatible data will block installation. Stop and reconcile it without
printing rows or disabling triggers.

### Terraform ownership

On 2027-01-01 the shared state lost both pairs between versions 140 and
141. The empty production bucket had only default rules. The guarded
initializer restored its lock and expiry policies. Neither shared-state
rollback nor a duplicate-create plan was applied.

The dedicated `personal-site-inbox-signal` workspace adopted both Neon
projects and both R2 buckets with four imports and no provider changes.
The next full plan was clean. Remote state metadata confirmed all four
addresses in the new workspace and none in the shared workspace.
Never reintroduce the old public-platform declarations.

### Initial setup and recovery

The package task `production:initialize` accepts only the
provider's initial policies on an empty bucket or an exact policy match.
It bootstraps the migrations only on an empty database. A mismatch needs
operator review. Never reset production to make initialization pass.

Doppler project and production environment quotas required two standalone
configs under `personal-site/ops`. The [account foundation declarations](../../infra/account-foundation/inbox-signal.tf)
adopt the existing configs. Its `inbox-signal:plan` and
`inbox-signal:apply` tasks only permit imports. If rebuilding, create
both empty configs through Doppler without inheritance before importing.
Keep deployment credentials in `ops_inbox_signal_deploy` and key material
in `ops_inbox_signal_production`. Review effective access and sync destinations
before delivery. Neither config should sync to GitHub or a general agent.

The `production:key:init` task generates a masked 256-bit AES-KW key in
memory and passes it to Doppler through stdin. Use it once on initial setup
with a single operator. If a key disappears, recover the prior version.
Generating a replacement cannot recover existing envelopes. Rotate within
12 months or immediately after suspected exposure. Verify every live
envelope and wait through the backup window before retiring a version.

### Deployment identity

On 2027-01-01 the [bootstrap plan](../../infra/account-foundation/cloudflare-token-plans/inbox-signal-deploy.yaml)
created the account-owned `hq-inbox-signal-deploy` token. The only destination
is the masked `CLOUDFLARE_API_TOKEN` entry in
`personal-site/ops_inbox_signal_deploy`. Its single Workers Scripts Write
grant applies across the Cloudflare account. Only use it for the private
`inbox-signal-content` Worker. Anyone who can change the deployed code can
access its bindings. Protect this identity accordingly.

Run `mise //packages/inbox-signal-data:production:identity:verify` for a
read-only active-token and Workers API check. This does not exercise a
deployment. During provisioning, separately inspect the verified token's
account policy with the provisioner. Check that its name is unique, it has
one allow policy, the sole permission ID matches the plan and the sole
resource is the production account. Do not print token IDs or API responses.

For supervised recovery follow the [bootstrap runbook](project-secret-bootstrap.md).
Review the plan with `mise //:project:secret-bootstrap:plan` and run
`mise //:project:secret-bootstrap:conformance` with the same plan path.
Verify the account against public-platform before proceeding. The original
run used a ten-minute read/write Doppler service token limited to the deploy
config. Supply that temporary writer through the plan's named environment
variable only for the approved apply. Never use the content config as a
destination. Revoke the temporary writer even on failure and confirm its
absence. No permanent writer or GitHub copy is required.

The bootstrap resume file prevents repeat issuance in the same checkout.
Check for an existing token and stored value before a fresh run. For rotation,
use a reviewed replacement name and fresh resume state, verify the replacement
and retire the old credential. For suspected exposure, revoke the affected
identity immediately and assess all Worker changes and bound secrets.

### Deploy and verify the private Worker

The [content Worker](../../packages/inbox-signal-data/scripts/production/worker.ts)
is synthetic-only. It rejects HTTP requests and has no configured trigger.
The [Wrangler configuration](../../packages/inbox-signal-data/scripts/production/wrangler.jsonc)
disables public URLs, previews, invocation logs and traces.

From the trusted workstation, review the bundle and run the deployment
task. Its prerequisites check the identity, key metadata, production stores
and local tests. Only the deployment identity goes to Wrangler.

```sh
mise //packages/inbox-signal-data:production:worker:deploy
mise //packages/inbox-signal-data:production:worker:verify
```

For a first deployment, deliver `INBOX_SIGNAL_KEK_V1` between those commands.
Confirm the private target and uploaded version before binding the secret.
Use a protected process to read the masked entry from the production config
into memory and send it directly to the Worker's secret API. Never put
the value in Terraform, Wrangler config, command arguments, logs or files.
The secret update creates a new version. Check that the expected version
serves all traffic. The verifier checks the live bindings, ingress, logging
and schedules without invoking the Worker or retrieving the key.

For a standalone canary, first verify that no schedule exists. Install a
temporary UTC Cron Trigger on this Worker only. Use a single future
slot and allow time for propagation before retrying. Check for a fresh success
receipt with `privateIngestionAllowed` set to false and matching aggregate
telemetry. Confirm the temporary work prefix is empty. Never print raw
objects or API responses. Remove the test trigger on success or failure,
preserving any unrelated schedules, then rerun the live verifier.

On 2027-01-01 version `4eeaa560-bc91-41c8-85e6-3d9e932bbedb` passed the
live canary at 21:23:30 UTC. The Worker encrypted a random fixture, rewrapped
its data key with the production key, read and decrypted the R2 object,
verified its contents and purged it. Independent readback confirmed the
success receipt, aggregate telemetry, empty temporary prefix and closed
ingestion gate. After trigger removal, the version served all traffic with
only the production bucket and key bound. No schedules, public routes,
custom domains, preview URLs, logging or tracing were enabled.

The earlier multi-slot schedule also produced receipts at 21:28 and
21:33 UTC after the removal request. All three synthetic runs passed
diagnostic validation. The follow-up check found no active trigger or
temporary ciphertext.

### Local authenticated service and recovery

Run this task with OpenSSL and DVC 3.67.1 at `~/.local/bin/dvc`. It needs no mailbox,
Doppler session or cloud account. It uses workerd with two disposable
local R2 stores, PGlite, a filesystem DVC remote and two local caches.

```sh
mise //packages/inbox-signal-data:lifecycle:service:local
```

The [IMAP reader](../../packages/inbox-signal-data/scripts/rehearsal/imap-reader.ts)
requires loopback STARTTLS, a pinned certificate, read-only INBOX selection,
the expected UIDVALIDITY and an exact UID and size match. The fixture checks
that the fetch uses `BODY.PEEK[]`. It includes a multipart message and
binary attachment. The reader refuses the Vector Bridge ports. The test
encrypts the returned bytes before seeding the local stores.

The [rehearsal Worker](../../packages/inbox-signal-data/scripts/rehearsal/content-worker.ts)
verifies ES256 owner grants against a pinned public key. The test signer
holds the private key outside the Worker. Grants last at most 60 seconds
and name the issuer, audience, owner, account, operation type, object
version, content class and journal revision. A revocation advances the
revision. Conditional updates reject conflicting decisions. Reads check
the revision again after decryption and return uncached bytes only while
the grant and object remain valid.

An archive request blocks reads. A separate confirmation must name the
original request and deadline. The test clock exercises 30 days of recovery,
the seven-day lock after a raw object write and annual exception review.
A hold cancels a pending request and stays in force until the owner releases
it. A later write that extends the lock invalidates the old deadline.

Confirmation returns HTTP 202 after the journal records the decision.
A recovery pass deletes the ciphertext and verifies direct lookup and
listing before removing the envelope. A fresh workerd process resumes
after a restart before deletion or a lost acknowledgement after deletion.
The terminal marker prevents restored ciphertext from becoming readable.
The next pass removes the restored copy. These markers use opaque object
paths and must stay separate from content-free deletion receipts.

For an evaluation sample, the Worker also requires a local service binding
to verify the catalogue and DVC copies. The test interrupts recovery
after deleting the database rows, restores a pre-purge snapshot, then
discards the acknowledgement after DVC garbage collection. Workerd
restarts between attempts. The operation keeps its original ID and
blocks reads until the test verifies absence in all stores. A second
database restore after completion exercises reconciliation again.
Only the explicit workstation task enables the real DVC test by default.

On 2027-01-01 the local service and IMAP tests passed. The Worker's keys,
owner identity, clock and storage were isolated test fixtures. The deployed
Worker and Vector host were unchanged. Never point the rehearsal Worker at
private data. If the test process is killed, inspect its abandoned
`signal-workerd-` directory and remove it after confirming run ownership.

### Owner-authorized inventory verification

The [issuer](../../packages/inbox-signal-data/scripts/production/issue.ts)
runs on the trusted workstation with OpenSSH in `/usr/bin` and GitHub CLI
at `/opt/homebrew/bin/gh` on macOS or `/usr/bin/gh` on Linux.
It checks the GitHub login and immutable
user ID against the approved owner, verifies current public key enrollment
and asks the SSH agent to sign a specific synthetic plan through OpenSSH.
The [pins](../../packages/inbox-signal-data/scripts/production/owner-pin.ts)
contain hashes of the owner identity and public key blob. Never copy the
private key or GitHub credential to Cloudflare. The Worker verifies the
pinned Ed25519 signature, application namespace, phase, scheduled minute,
age and exact fixture manifest. It accepts no arbitrary payload, object
path, callback URL, mailbox identity or private read grant.

Removing a key from GitHub blocks the normal issuer. The Worker trusts
the pinned key independently. To revoke that authority, remove the
trigger and pending command, then redeploy with an approved replacement
pin or roll back to the previous canary-only version. A stolen signing
key can authorize synthetic operations until the pin is retired. Neither
the public URL nor the Vector status socket can invoke this path.

Before each run, check the full Terraform plan, production controls,
key metadata, live bindings, absence of schedules and diagnostic cleanup.
Use a single operator. Run the local tests first. Through the same scoped
stdin launcher described for the isolated R2 remote, invoke
`mise run --raw //packages/inbox-signal-data:lifecycle:deployed`.
The launcher must pass the SSH agent socket. The mise task supplies the
pinned Doppler executable to the schedule helper. The rehearsal process
uses the infrastructure config for Neon and R2. Only a separate schedule
helper receives the deployment token. Never forward the bootstrap
authority to either process.

The [runner](../../packages/inbox-signal-data/scripts/production/deployed.ts)
binds a pair of one-time scheduled invocations to the catalogue fixture.
The runner installs two specific UTC times together on an empty schedule.
It allows at least sixteen minutes for propagation before the first slot.
The second slot follows four minutes later. It signs each command only
shortly before that slot and removes the exact pair on exit. A command
must arrive within two minutes of its scheduled minute and less than ten
minutes after signing. A missed schedule fails closed. Wait for cleanup
before retrying. No continuing trigger is required. A fixed failure
flag can distinguish authorization failure from an incomplete inventory
operation without recording an exception, identifier or request.

1. The workstation verifies purge across the rehearsal bucket, catalogue,
   evidence, action history, derived fixture, read cache, DVC remote and
   both caches. It restores an isolated Neon branch, checks the original
   links and reconciles the later purge. Wait for the isolated archive
   cleanup signal before revoking the temporary DVC credential. Its
   launcher must also revoke on failure and verify absence.
2. After cleanup the issuer signs the preparation plan. The Worker derives
   the fixture marker from the operation, reconstructs both messages and
   checks each digest. It encrypts fresh copies under a disposable key
   and rewraps them with the active content key. Only the run's temporary
   prefix is available to the synthetic content service. It checks
   authorized reads, stale grant rejection, pending deletion, undo and
   confirmation using a test clock. It stops after the first delete,
   leaving a durable journal. The runner checks the exact surviving keys
   and a missing direct lookup. No success receipt exists at this point.
3. Only after both checks does the issuer sign reconciliation for the
   same manifest. This signature attests to the workstation checks. The
   Worker has no DVC credentials or database role. It reopens the journal,
   verifies the surviving control, removes the remaining ciphertext,
   exercises a restored copy against a tombstone and clears the run
   prefix. The runner matches the fresh receipt and telemetry by
   operation, removes the command and verifies cleanup. Require the
   final CLI receipt and repeat the deployment and diagnostic checks.
   Confirm the rehearsal bucket is empty and Neon has only its base
   branch.

On interruption do not sign a manual completion. Confirm run ownership,
remove only its exact schedule and command, and inspect the temporary
prefix for incomplete work. It has a one-day expiry backstop. Resolve
or wait for cleanup before repeating the whole test. The new operation
must receive new signatures. Never use a prior receipt to close a failed
run or treat synthetic verification as an archive deletion receipt.

### Deployed verification evidence

On 2027-01-01, Worker version `4deccb93-0932-454f-b885-18394101b720`
passed the paired 23:32 and 23:36 UTC slots for synthetic operation
`7aedd197-17fb-4746-8e48-5c6b997ff1d0`. The migration was
`0001_enforce_content_free_audit_events` and the envelope version was 1.
The Worker recorded completion at 23:36:42 UTC. The workstation completed
verification at 23:36:52 UTC after schedule cleanup. Independent readback
matched the receipt and aggregate telemetry. Private ingestion stayed off.

The operation covered all six encrypted classes, two threaded messages,
linked evidence and actions, all thirteen catalogue tables, the isolated
Neon restore, remote DVC garbage collection and both test caches. The
rehearsal bucket and production temporary prefix were empty and Neon had
only the synthetic base branch. The temporary credential was revoked and
confirmed absent. The live version served all traffic with only the
production bucket and content key. The verifier found no triggers, public
routes, previews, custom domains, logging or tracing.

Earlier short-lead attempts missed their slots. Another attempt stopped
after preparation with a workstation error. Only that verified orphan's
temporary copies were removed, with direct lookup and listing checks.
Those attempts supplied no completion evidence. The passing run finished
the isolated work before scheduling and used a fresh operation. The
two live invocations prove a durable handoff. The separate local workerd
test forces a process restart.

## Bounded Proton import

**Private ingestion remains disabled.** The checked-in deployment has no
private route, catalogue credential or private policy. The GitHub and SSH
verification identity can only authorize synthetic tests. The Vector
status socket grants no message reads. Keep the Mac Bridge on loopback.

### Rehearse without a mailbox

```sh
mise //packages/inbox-signal-data:lifecycle:ingestion
mise //packages/inbox-signal-data:lifecycle:local
mise //packages/inbox-signal-data:production:worker:check
```

The [batch test](../../packages/inbox-signal-data/tests/private-archive.integration.test.ts)
starts a synthetic STARTTLS server, local workerd, persistent test R2
and PGlite. It runs the Mac sync logic and the Worker request handler
with the restricted database role. It interrupts an encrypted write,
rolls back the catalogue, retries the batch, checks exact raw and
attachment bytes, disconnects the provider and exercises owner controls.
It interrupts a purge, restarts workerd and replays the decision against
a restored database. The test clock, fault injection and local SQL
transport exist only in the harness. The separate local lifecycle test
covers the broader inventory, key rewrapping and both managed DVC caches.

These tests do not exercise a deployed private route, live Neon driver,
real lock interval or production restore. Keep private samples, derived
data, exports, retained document copies and provider actions disabled.
Unexpected dependencies block the bounded purge.

### Before enabling the first batch

1. Review the full Terraform plan. Verify the production store identities,
   policy, key age, trigger list and audit controls. The historical
   deployment predates migration 0002. After change approval use
   `mise //packages/inbox-signal-data:production:migrate:proton` on the
   trusted workstation. It checks the previous migration hashes and times,
   accepts only the provider enum addition and reads the journal back.
   Run `mise //packages/inbox-signal-data:production:verify` afterwards.
   Never use initialization to repair a populated database.
2. Have the administrator apply the [restricted grants](../../packages/inbox-signal-data/scripts/private/role.sql)
   once in the dedicated database. The role starts with login disabled.
   Provision its login through the isolated secret mechanism. Bind only
   that role's direct TLS connection as `INBOX_SIGNAL_CATALOGUE` on the
   content Worker. Check the Neon endpoint against the production branch.
   Keep database administration, deployment and content keys separate.
3. Provision a private authenticated TLS path from the Mac to
   `https://inbox-signal.internal/v1/archive` with a private service
   binding to the Worker. Preserve the signed destination and body. Disable
   body, header, request and trace capture, caching and redirects. Keep
   public routes, preview URLs and schedules off. The synthetic deployment
   verifier expects exactly two bindings and synthetic receipts. A private
   rollout needs separate verification of the additional bindings, route
   isolation, key rotation and recovery on a synthetic canary first.
4. Obtain the owner's explicit approval for the provider, mailbox, exact
   UIDs, time limit and independent archive retention. Verify mailbox
   ownership and enroll independent P-256 public keys. Keep the owner
   signing key outside agent access. Store only the adapter's private
   JWK in the password field of the unique `Inbox Signal Mac Import`
   login in the Mac agent vault. The separate Bridge login remains
   `Proton Mail Bridge Mac`. Never put a key, login or policy in chat,
   command arguments, source control or the cluster.
5. Use the [policy schema](../../packages/inbox-signal-data/scripts/private/protocol.ts)
   for the Worker secret `INBOX_SIGNAL_PRIVATE_POLICY` and the identical
   Mac file `~/Library/Application Support/Inbox Signal/import.json`.
   Require a regular single-link file owned by the operator with mode
   `0600` under a private directory. Include distinct owner, adapter and
   account UUIDs, both public JWKs, policy revision, the mailbox digest
   computed by `mailbox()`, INBOX UIDVALIDITY, previous cursor UID
   (`after`, initially zero), one to ten increasing UIDs and
   `importUntil` in Unix seconds. The administrator provisions the matching
   active `proton_bridge` account with that digest as `provider_account_id`
   and one `INBOX` sync row with cursor `UIDVALIDITY:after`. Never reset a
   cursor on UIDVALIDITY change. Review a new scope instead.
6. Once every gate passes, the one-shot Mac task is
   `mise //packages/inbox-signal-data:proton:import -- --import-approved`.
   It checks the signed Bridge process and certificate, then requests
   the committed cursor before opening INBOX read-only. It uses UID
   `BODY.PEEK[]` and accepts at most 1 MiB per message and 16 attachments.
   Missing, changed or oversized inputs stop the batch. Retry the same
   authorized scope while valid. Reapprove expired scopes. A new batch
   starts at the committed cursor with a higher policy revision. Remove
   the local policy after use. No automatic polling runs.

### Owner recovery and rollback

The [owner protocol](../../packages/inbox-signal-data/scripts/private/protocol.ts)
signs the full policy and exact request body for up to 60 seconds. Use
`signedRequest` in a trusted owner process. Never print the response,
bearer token, command or mail. The adapter key only permits `cursor`
and `import`. To pause imports, revoke the adapter key and publish a new
policy revision with empty UIDs while retaining owner access.

Use `inspect` to review the affected objects, earliest lock expiry,
manifest and revision. A `read` names one object at that revision.
`revoke` invalidates outstanding reads. A scoped `hold` records the
reason, owner and annual review date. Only the owner can `release` it.
A deletion `request` requires the reviewed manifest and blocks reads.
Use `restore` with the operation before final confirmation to cancel.
The earliest confirmation is the later of 30 days after request and
seven days after storage. Sign a fresh `confirm` naming the exact
operation, revision, deadline and manifest. HTTP 202 records the
decision. It does not prove deletion.

Sign `recover` for the same UID and operation until absence is verified.
The service checks R2 lookup and listing for each ciphertext and envelope,
removes database links and unreferenced hashes, commits SQL, and writes
the content-free receipt. The provider remains unchanged. After a database
restore keep access closed, retain the independent R2 journal and replay
confirmed purges before reopening. A tombstone prevents reimport even if
an older database still contains the message. Keep interrupted writes
and locked content intact for reconciliation. If the source disappears
before a retry, stop and escalate for owner review.

On failure close ingress and remove any canary trigger. Revoke compromised
credentials. Preserve locked objects, keys, database history, the journal
and audit evidence. Repeat [ADR 000](../../ui/content/projects/inbox-signal/adrs/000-private-mail-data-lifecycle.mdx)
after relevant changes and at least every 90 days while holding raw mail.

## Outlook migration

[Proton Easy Switch](https://proton.me/support/switch-from-outlook-to-proton)
can import existing Outlook mail. Forwarding new arrivals is a separate
choice. A future migration trial should use a synthetic source folder and
check attachment integrity, thread identity, repeat imports and source
provenance. Treat copies in Proton and Outlook as separate deletion scopes.
The [Vector count socket](inbox-signal-proton-status.md) grants no message
reads or migration authority.
