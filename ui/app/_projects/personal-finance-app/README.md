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
to `assettracker:data:v4`. The newest version takes precedence even after a
clear or reset. Close older tabs before editing. Their writes go to retired
storage keys and will be ignored by the current build.
State Pension edits, loan and equity edits, income imports and clears require
Web Locks and share the original v1 lock with other workspace changes.
All v4 writes, including imports, backup restores, clears and resets, require
Web Locks. Reads and backup downloads remain available without them.
Version 6 backups include forecasts. Earlier backups can still be restored.

## Recovering a workspace after a rollback

Once a workspace uses v4, deploy a build that retains the v4 reader and the
version 6 backup reader even if the forecast editor is reverted. A v3 build
can show a load error or stale data if the upgrade was interrupted. Reloading
that build cannot recover the latest data.

If an older build has already been deployed, stop editing and leave browser
storage intact. Deploy the last working v4-capable build on the same origin.
Reopen Asset Tracker in the same browser profile, verify the latest balances
and forecasts, then download a new backup. Do not copy v4 data into an older
key or clear the site to dismiss a load error.
