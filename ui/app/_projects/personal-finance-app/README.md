# Personal Finance project UI

This directory owns the Personal Finance browser product currently mounted at
`/assettracker` in the shared `robbiepalmer.me` Next.js application.

The `routes` modules are the project's public entry points. Files under
`ui/app/assettracker` provide Next.js metadata and route conventions, then
delegate rendering here. Product components, domain logic, browser persistence,
demo data, and unit tests stay inside this directory.

The browser reads existing workspaces from `assettracker:data:v1`. Saving or
restoring income with member IDs moves the workspace to `assettracker:data:v2`.
Once present, v2 takes precedence even after a clear or reset. Changes from
older tabs that still write v1 are ignored. Reload those tabs before editing.
Income imports and clears require Web Locks and share the original v1 lock
with other workspace changes.
