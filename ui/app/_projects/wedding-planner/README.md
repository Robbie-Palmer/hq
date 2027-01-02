# Wedding planner project UI

This directory owns the Wedding planner browser product mounted at
`/wedding-planner` in the shared Next.js application. Public route files provide
Next.js metadata and route conventions, then delegate rendering here. The
`routes` directory maps stable URLs to wedding-owned workflows. Shared page,
form, table, empty, loading, and error patterns live under `components`.

`application` contains browser adapters and wedding-owned use cases.
`components` handles interaction and presentation. Business rules and the
canonical `WeddingPlan` model belong to `packages/wedding-planner-domain`.

`application/plan-codec.ts` is the boundary for saved plan text. It parses the
current versioned backup into `WeddingPlan`, while `WeddingPlanDraft` remains an
editor-only projection. PostgreSQL stores the versioned plan for each authenticated
owner. An explicitly paired partner edits the same plan from a separate Google
session. No private plan is loaded from or written to browser storage.

The owner signs in once before the partner can open the shared plan.
Either person can then start it. Use **Refresh plan** to load the other
person's saved changes. The button is disabled during a save and while
a draft needs recovery. If you have typed a guest name or song details
without adding them, cancel the browser's reload prompt to keep editing.
Concurrent edits use the same revision checks as edits in separate tabs.

Private workflow URLs are `/wedding-planner/readiness`, `/guests`,
`/accommodation`, `/seating`, `/music`, and `/exports`. Accommodation has
stable child URLs for sharing choices, inventory, costs, and the calculated
room plan. Guest selection uses the `guest` query parameter so refresh and
browser history restore the selected record.

## Editing and recovery

Start with two partner names, a fictional sample, or a version 2 JSON backup.
A blank plan starts with ten places at the top table and one table of eight.
Both capacities can be changed in Seating. Exports offers a confirmed restart
for a sample. Importing a backup validates the file before replacing an
existing plan. A URL alone cannot create a sample.

The private layout mounts a single `PlanSession`. Routes edit the same draft.
`usePlanState` serializes writes, combines pending edits and keeps a failed
draft available for export. Await `flush()` before an operation that needs
acknowledged data. **Retry save** resends the latest draft after a temporary
failure. A conflict leaves the draft in memory. Choose **Download unsaved
draft** before reloading, then compare it with the current server plan.

The layout always loads the current owner's plan through the authenticated
API. A signed-out visitor must sign in with an approved Google account. Only
a validated `plan_missing` response enables creation. The first save posts
the account email from that response. Later saves include the plan ID and
revision. Session loss locks the editor. Signing out revokes the cookie and
signals other open planner tabs to close their editors.

The guest playlist uses a separate invite token. Only an anonymous voter ID
is kept in a session cookie scoped to the playlist page. Suggestions and
votes are stored in PostgreSQL. Guest requests omit owner credentials.

## Extending the planner

- Define new checks in the domain readiness report. Give each issue a stable
  ID, severity, safe summary and destination. Group labels and their order
  live in `application/readiness.ts`. The read-only overview links to the
  editing workflow. Check selection lives at `/wedding-planner/readiness/settings`.
- Apply guest edits through the domain commands in `application/guest-state.ts`.
  Custom fields come from the imported guest directory. The editor respects
  the couple's view and edit permissions and keeps the field's declared type.
- Change the common transport schemas in `packages/wedding-planner-contracts`.
  Keep Worker and database imports outside the browser. See the
  [API runbook](../../../../workers/wedding-planner-api/README.md) for rollout.

Run `mise //ui:test:wedding` for UI and proxy tests. With Docker available,
run `mise //:wedding:check` to include the domain, database and Worker.

Run `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder mise //ui:test:e2e:wedding`
with Docker for Chromium tests. The CI task `//ui:test:e2e:wedding:database`
runs the same suite. Each test signs in a synthetic owner through Better Auth
on a local Worker backed by disposable PostgreSQL. The tests exercise private
saves, recovery and guest sharing. They save mobile and desktop screenshots
in `ui/test-results/wedding-planner`. They do not exercise the deployed Pages
proxy, Cloudflare Access or live Google OAuth.
