# Personal Finance project UI

This directory owns the Personal Finance browser product at
[The Long Sum](https://thelongsum.com/assettracker). Browser storage is
origin-specific. Export a backup before leaving the old origin and restore
it on the new one.

The `routes` modules are the project's public entry points. Files under
`ui/personal-finance-app/app/assettracker` provide Next.js metadata and route conventions, then
delegate rendering here. Product components, domain logic, browser persistence,
demo data, and unit tests stay inside this directory.

The browser reads existing workspaces from `assettracker:data:v1`. Saving or
restoring income with member IDs moves the workspace to `assettracker:data:v2`.
Saving or restoring loans and shared equity upgrades storage to
`assettracker:data:v3`. Saving or restoring a State Pension forecast moves it
to `assettracker:data:v4`. A saved household retirement plan upgrades storage
to `assettracker:data:v5`. Saving or restoring a monthly saving scenario moves
it to `assettracker:data:v6`. Saving or restoring a household relationship
moves it to `assettracker:data:v7`. Choosing or restoring a default cash account
uses `assettracker:data:v8`. The newest version takes precedence even after a
clear or reset. Close older tabs before editing. Their writes go to retired
storage keys and will be ignored by the current build.
State Pension edits, loan and equity edits, income imports and clears require
Web Locks and share the original v1 lock with other workspace changes.
All writes from v4 onwards, including imports, backup restores, clears and resets, require
Web Locks. Reads and backup downloads remain available without them.
Downloads use version 10 for default cash accounts, version 9 for relationships, version 8 for saving scenarios
without relationships and version 7 otherwise. All four include any saved
retirement plan. Earlier backups, including
version 6 with State Pension forecasts, can still be restored.

Close older tabs before saving or restoring scenarios. A tab running the v5
build can report a clear, reset or restore as complete while the v6 workspace
remains unchanged. Reopen the current build before repeating the operation.
The v6 reader checks for newer storage before allowing these operations.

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
