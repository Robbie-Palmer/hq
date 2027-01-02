# Personal Finance project UI

This directory owns the Personal Finance browser product at
[The Long Sum](https://thelongsum.com/assettracker). Signed-out visitors
get a temporary household. The Worker sets an HTTP-only demo cookie and
checks the selected household on each request. Demo access expires after
24 hours. The daily cleanup removes expired households from the active
database. Use fictional data only. Google sign-in for approved users
opens a separate household without transferring demo changes.

Both modes use the [Finance API proxy](../../infra/public-platform/README.md#finance-api-credentials-for-pages).
The standalone site uses `/api/auth/*` for sign-in and `/api/v1/*` for household data.
Run the finance database migration and deploy the Worker before deploying
the UI. Local static builds on loopback use the browser fixture for offline
development and tests. On the public site, Imports lets users download
earlier browser data without uploading it.

## Earlier browser storage

The browser reads existing demo workspaces from `assettracker:data:v1`. Saving or
restoring income with member IDs moves the workspace to `assettracker:data:v2`.
Saving or restoring loans and shared equity upgrades storage to
`assettracker:data:v3`. Saving or restoring a State Pension forecast moves it
to `assettracker:data:v4`. A saved household retirement plan upgrades storage
to `assettracker:data:v5`. Saving or restoring a monthly saving scenario moves
it to `assettracker:data:v6`. Saving or restoring a household relationship
moves it to `assettracker:data:v7`. Saving or restoring a default cash account,
a separate National Insurance pay figure or a plan that continues dated payroll
uses `assettracker:data:v8`. The newest version takes precedence even after a
clear or reset. Close older tabs before editing. Their writes go to retired
storage keys and will be ignored by the current build.
State Pension edits, loan and equity edits, income imports and clears require
Web Locks and share the original v1 lock with other workspace changes.
All writes from v4 onwards, including imports, backup restores, clears and resets, require
Web Locks. Reads and backup downloads remain available without them.
Downloads use version 10 for these payroll settings, version 9 for relationships, version 8 for saving scenarios
without relationships and version 7 otherwise. All four include any saved
retirement plan. Earlier backups, including
version 6 with State Pension forecasts, can still be restored.

Close older tabs before saving or restoring scenarios. A tab running the v5
build can report a clear, reset or restore as complete while the v6 workspace
remains unchanged. Reopen the current build before repeating the operation.
The v6 reader checks for newer storage before allowing these operations.

## Local sign-off

Run the fast project-owned checks while developing:

```sh
mise //:finance:signoff:quick
```

Run the complete sign-off before requesting review:

```sh
mise //:finance:signoff
```

The complete sign-off includes the data and API integration suites, so it
needs a Docker-compatible daemon or an isolated `TEST_DATABASE_URL` with
`ALLOW_INTEGRATION_DATABASE=1`. Top-level tasks run in parallel, bounded by
the machine's available CPU and memory. Set `FINANCE_SIGNOFF_JOBS` to a
positive integer to override that limit on a larger machine such as Vector.
When `TEST_DATABASE_URL` is supplied, the destructive integration suites run
sequentially against that database.

When Vector is busy, include `<!-- finance-ci: hosted -->` on its own line
in the PR description before opening the PR or pushing the next commit.
Skip both commands below and wait for hosted checks instead.

Otherwise, for a finance-only PR, request merge evidence immediately after pushing.
With the App enabled, substitute the PR number for `NUMBER` below.

```bash
mise //:finance:signoff:submit -- NUMBER
mise //:finance:signoff:verify -- NUMBER
```

Vector tests a clean copy of the pushed commit. The Pi verifies its signature
and publishes `local-signoff/personal-finance`. A matching result replaces
the hosted finance unit, type, market and model checks. GitHub still runs
the shared UI checks and Chromium tests alongside verification. An ordinary
local run supplies feedback only. See the [operator guide](../../homelab/finance-signoff/README.md)
for eligibility, activation and hosted fallback.

## Comparing tax estimates

Open **Household view** to record a relationship between two members. In
**UK tax position**, choose their names together to see the sum of both
estimates. If either person has no tax inputs, set up their assumptions
first. The export always covers the whole household and is available only
in that view.

A planned change can specify a month or a day. The inheritance trial shows
both possibilities within an uncertain month. It never updates the confirmed
relationship or either income tax estimate. Close older tabs before saving
relationships and keep backups private.

## Saving a retirement plan

The planner keeps edits in this browser for each workspace, member view and
currency. Choose **Save household plan** in the household view to include one
plan in future backups. **Revert to saved plan** discards edits to that plan.
Changing currency leaves the plan in its original currency until you choose
to replace it. Member edits remain separate. There is no server sync.

If another tab saves a different plan, the planner keeps your edits visible
and blocks saving over the newer version. Copy any changes you want to keep,
then revert to the saved plan and reapply them. Reload first if prompted.

Downloads read the latest saved workspace, including changes saved in another
tab. If the browser cannot read that data, the download stops and shows an
error. Console diagnostics and Redux DevTools omit the saved plan.

Restoring a backup starts a fresh workspace and opens its saved plan when
the currency matches. Edits from older builds have no workspace ID. Use
**Load earlier browser edits** to review them before saving.

## Exploring lifetime balances

Choose **Explore monthly balances** to see the stop-work forecast under the
central assumptions. The chart uses prices at the projection start. Available
capital accounts for withdrawal tax and fees. Locked pensions and property
are shown at their gross values, and debt is negative.

Drag the date range to zoom in or jump to the first statement on or after
a milestone. Expand a statement to see projected prices for that month.
The account table starts with the previous closing balance, adds deposits,
returns, transfers and principal repayments, then subtracts gross withdrawals.
A shortfall stays on the statement even if a later receipt restores the balance.
Exploring the forecast does not change the saved plan.

## Recovering a workspace after a rollback

After a workspace upgrades to v8, keep the v8 workspace reader and the
version 10 backup reader even if the planner changes are reverted. An older
build can show stale data or a load error.

If an older build has already been deployed, stop editing and leave browser
storage intact. Deploy the last working v8-capable build on the same origin.
Reopen Asset Tracker in the same browser profile, verify the latest balances,
forecasts, default cash accounts, relationships, saved plan and saving scenarios, then download a
new backup. Do not copy v8 data into an older key or clear the site to dismiss a load error.
