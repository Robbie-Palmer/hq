# Personal Finance project UI

This directory owns the Personal Finance browser product currently mounted at
`/assettracker` in the shared `robbiepalmer.me` Next.js application.

The `routes` modules are the project's public entry points. Files under
`ui/app/assettracker` provide Next.js metadata and route conventions, then
delegate rendering here. Product components, domain logic, browser persistence,
demo data, and unit tests stay inside this directory.

The browser reads existing workspaces from `assettracker:data:v1`. Saving or
restoring income with member IDs moves the workspace to `assettracker:data:v2`.
Saving or restoring loans and shared equity upgrades storage to
`assettracker:data:v3`. Saving or restoring a State Pension forecast moves it
to `assettracker:data:v4`. A saved household retirement plan upgrades storage
to `assettracker:data:v5`. The newest version takes precedence even after a
clear or reset. Close older tabs before editing. Their writes go to retired
storage keys and will be ignored by the current build.
State Pension edits, loan and equity edits, income imports and clears require
Web Locks and share the original v1 lock with other workspace changes.
All v4 and v5 writes, including imports, backup restores, clears and resets, require
Web Locks. Reads and backup downloads remain available without them.
Version 7 backups include the saved retirement plan. Earlier backups,
including version 6 with State Pension forecasts, can still be restored.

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

## Recovering a workspace after a rollback

After a workspace upgrades to v5, keep the v5 workspace reader and the
version 7 backup reader even if the planner changes are reverted. An older
build can show stale data or a load error.

If an older build has already been deployed, stop editing and leave browser
storage intact. Deploy the last working v5-capable build on the same origin.
Reopen Asset Tracker in the same browser profile, verify the latest balances,
forecasts and saved plan, then download a new backup. Do not copy v5 data into
an older key or clear the site to dismiss a load error.
