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
clear or reset. Reload older tabs before editing, as their writes are ignored.
State Pension edits, loan and equity edits, income imports and clears require
Web Locks and share the original v1 lock with other workspace changes.
Version 6 backups include forecasts. Earlier backups can still be restored.
