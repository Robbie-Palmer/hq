# Personal Finance infrastructure operations

Use this runbook for credential rotation, drift, destructive plans, state
recovery, and the first workload handoff. Freeze provider-console and
infrastructure changes before recovery work. Start from a clean checkout at a
reviewed revision.

## Rotate a delivery credential

1. Create a replacement with the same or narrower permissions.
2. Write it directly to `TF_API_TOKEN` in the affected `personal-finance`
   config: `ops`, `drift`, or `apply`. Do not pass it in a command argument or
   copy it into a file.
3. Run the matching plan or drift task. For `apply`, run a plan but do not
   apply a change merely to test the token.
4. Sync only the matching GitHub environment and rerun its workflow.
5. Revoke the old credential after the workflow succeeds.

Keep the old and new credentials valid at the same time when the provider
supports overlap. A lost token requires the separately held HCP owner recovery
method. GitHub and Doppler must not be the only places that can recover HCP.

## Investigate drift

Run:

```bash
mise run //infra/personal-finance:plan:drift
```

Exit code 2 means Terraform found drift. During the delivery-only phase, any
resource action is unexpected because this root declares no workload. Inspect
the workspace state and run history without downloading or printing secret
values. Do not apply an empty configuration to erase unknown state.

After runtime resources arrive, classify each difference as an intentional
emergency change, an accidental provider-console change, or a stale state
entry. Preserve intentional changes in configuration before applying. Restore
accidental changes only through a reviewed plan. Import an existing object
before Terraform manages it.

## Review a destructive plan

Stop on every delete, replacement, state move, or provider-driven rotation.
Confirm the resource owner, data-retention effect, recovery path, and exact
import address. Store exports or backups outside this Terraform workspace when
the resource contains user data. Approve the saved plan only after a second
plan from the reviewed revision shows the same actions.

The empty baseline must never produce a destructive plan. Treat one as a state
ownership incident, not as routine cleanup.

## Recover remote state

1. Freeze applies and provider-console edits.
2. Verify a fresh HCP owner login using the separately held recovery method.
3. Inspect workspace run history and state versions. Restore the newest known
   good state version in HCP instead of creating a new workspace.
4. Run `mise run //infra/personal-finance:plan` with plan credentials.
5. Require a no-change plan, then run it again to confirm the result.

Do not migrate to local state during an incident. Do not delete and recreate
`personal-site-personal-finance`; account foundation protects its identity and
records which workspaces may consume its state.

## Hand off to runtime provisioning

The runtime ticket may add workload providers and resources only after:

- account foundation has created the HCP, Doppler, and GitHub containers;
- the three environment root configs contain credentials appropriate to their jobs;
- credential sync has completed after environment protection was verified;
- the pull-request, drift, and apply workflows have each run successfully; and
- two consecutive plans from this empty root report no changes.

Remove or replace the `test:foundation` guard in the same reviewed change that
adds the first workload declaration. Document provider permissions, imports,
backup ownership, and state-sensitive values before that apply.

## Roll back an application release

Apply committed database migrations before deploying the Worker that consumes
them. Migrations must remain compatible with the previously deployed Worker so
an application rollback never requires reversing persisted data. For the
normalized finance schema, use the production operations workflow's rollback
option. Supply the reviewed 40-character Git revision. The workflow sets
`ROLLBACK_REVISION` and requires a matching `PERSONAL_FINANCE_ROLLBACK_GIT_REVISION`
and `PERSONAL_FINANCE_ROLLBACK_VERSION_ID` in the production apply configuration.
Before switching traffic, verify the reviewed revision supports the deployed
Pages client's sign-in and v1 routes, including the approved email check.
The smoke test checks the active version, health, canary authentication,
Google sign-in capabilities and rejection of anonymous v1 requests.

### Check retirement draft compatibility

Apply migration `0052` before deploying a Worker that reads the new retirement
draft columns. Once clients can save or export these drafts, keep a compatible
Worker serving all planning, projection and restore requests. Older v1 Workers
can return success while silently dropping `currency`, `housingPropertyId` and
`pensionAccessOverride`. A successful health check cannot detect that loss.

Before approving a rollback revision, test the candidate Worker against the
deployed schema. Start in a disposable checkout of the candidate with both
revisions available. Set `RELEASE_REVISION` to the deployed release. Bring
over only its migrations and integration tests, leaving the candidate's
Worker, contracts and repositories in place.

```bash
git restore --source="${RELEASE_REVISION:?Set the deployed release revision}" --worktree -- \
  packages/personal-finance-data/drizzle workers/personal-finance-api/tests/integration/auth.test.ts
env -u TEST_DATABASE_URL -u ALLOW_INTEGRATION_DATABASE \
  mise //workers/personal-finance-api:test:integration -- -t "preserves retirement choices"
```

Discard this checkout after testing. Confirm the test ran and passed before
recording the Worker version mapping.

If the candidate cannot preserve all three choices, roll forward or block
access to household `/planning`, `/projection` and `/restores` routes for all
clients before switching traffic. Verify the block and keep it in place until
a compatible Worker passes the test.

Retain the original backup. A projection exported by an older Worker may
already be missing the choices. Upgrading alone cannot recover a draft saved
without them. Compare the latest draft with the last intact version and
reconcile subsequent edits before saving again. If an older Worker restored
an incomplete replacement, restore the intact backup with a fresh replacement
ID and idempotency key after reconciling edits. Replaying the old request
only returns its original receipt.

### Recover a pre-v1 Worker

If only a pre-v1 Worker is available, withdraw the dependent Pages client and
disable its Finance proxy first. Verify that the proxy is unavailable before
setting `PERSONAL_FINANCE_PAGES_CLIENT_WITHDRAWN=1` for this rollback only.
That setting allows health and canary checks without the browser routes.
Clear the setting and verify the full smoke test on a compatible Worker before
restoring Pages access.

### Run a direct rollback

For direct recovery with the same production bindings, set
`ROLLBACK_REVISION` to the reviewed Git revision and run both commands.

```bash
export ROLLBACK_REVISION="${REVIEWED_GIT_SHA:?Set the independently reviewed Git revision}"
mise //infra/personal-finance:rollback:production
mise //infra/personal-finance:smoke:production
unset ROLLBACK_REVISION
```

Leave the additive tables and migration journal in place. Diagnose and repair a failed
migration forward from a fresh backup rather than dropping finance tables.

Migration failures emit only a deployment label and stable error code. Keep
database URLs, SQL values, household identifiers, and financial content out of
telemetry and incident notes.
