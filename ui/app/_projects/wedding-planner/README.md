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
editor-only projection. The browser repository stores that format under the
`wedding-planner:plan:v2` key.

Private workflow URLs are `/wedding-planner/readiness`, `/guests`,
`/accommodation`, `/seating`, `/music`, and `/exports`. Accommodation has
stable child URLs for sharing choices, inventory, costs, and the calculated
room plan. Guest selection uses the `guest` query parameter so refresh and
browser history restore the selected record.

## Editing and recovery

Start with two partner names, a fictional sample, or a version 2 JSON backup.
A blank plan starts with ten places at the top table and one table of eight.
Both capacities can be changed in Seating. Exports offers a confirmed restart
for a sample. If a saved plan fails validation, download its original contents
before importing a corrected file. Loading a broken plan never seeds a sample.

The private layout mounts a single `PlanSession`. Routes edit the same draft.
`usePlanState` serializes writes, combines pending edits and keeps a failed
draft available for export. Await `flush()` before an operation that needs
acknowledged data. **Retry save** resends the latest draft after a temporary
failure. A conflict leaves the draft in memory. Choose **Download unsaved
draft** before reloading, then compare it with the current server plan.

Users choose **Check server** in Exports. Where sign-in is configured, they
can open an existing plan or confirm an initial copy to the displayed account.
The server copy includes private notes. Opening it leaves the browser copy
unchanged. Only the selected plan ID goes in session storage. Reloading the
tab checks the session and ID again. **Return to browser copy** selects the
original local version. **Sign out** also revokes the session. The guest
playlist route bypasses the private layout and uses its own API.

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

Run `mise //ui:test:wedding`
and `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder mise //ui:test:e2e:wedding`.
The static Chromium suite uses fictional data and a simulated transfer endpoint.
It saves mobile and desktop screenshots in `ui/test-results/wedding-planner`.

With Docker available, run `mise //:wedding:check` for the combined domain, UI,
proxy, database and Worker suite. To add browser coverage, run
`NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder mise //ui:test:e2e:wedding:database`.
This adds a local Worker, disposable PostgreSQL database and synthetic
sessions. The browser tests exercise private saves and guest sharing. They
bypass deployed Pages, Cloudflare Access and Google OAuth.
