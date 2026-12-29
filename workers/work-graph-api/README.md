# Work Graph API

This Cloudflare Worker exposes the Work Graph REST contract from
`openapi.json`. Production traffic reaches it only through
`https://work-graph.robbiepalmer.me`, which Cloudflare Access protects with a
Service Auth policy. The Wrangler config disables `workers.dev` and preview
URLs.

## Local development

Create Doppler config `work-graph/dev_work_graph` with `DATABASE_URL`, then
run:

```bash
mise run //workers/work-graph-api:dev
```

The dev helper maps `DATABASE_URL` to Wrangler's local `HYPERDRIVE` connection
string. `.dev.vars.example` documents the fallback for a local PostgreSQL
instance. Never put a Neon URL in a committed Wrangler file.

## Production deployment

Provision the dependencies first by following
[`infra/work-graph/README.md`](../../infra/work-graph/README.md). Then sync
Doppler config `prd_work_graph` into the `production-work-graph` GitHub
environment:

```bash
scripts/sync-doppler-github-envs.sh production-work-graph
```

The config needs the values written by Terraform plus a dedicated
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for Wrangler. Give that token
Workers editor access scoped to the existing `work-graph-api` Worker. Worker
bindings do not require separate Hyperdrive access. Do not reuse the broader
infrastructure token.

Deploy in this order:

1. Apply the Work Graph Terraform root and run its state credential check.
2. Apply committed migrations to `DATABASE_URL` with
   `mise run //packages/work-graph-db:db:migrate`.
3. Run `mise run //workers/work-graph-api:deploy`.
4. Run `mise run //workers/work-graph-api:smoke:production`.

The deploy helper reads the public Hyperdrive ID from the environment and
creates a mode-0600 temporary Wrangler config. It unlinks that file on exit.
Terraform's secure helper installs the database password in Hyperdrive before
this step. The Worker has no database secret.

CI performs the same sequence after changes reach `main`. Restrict the
`production-work-graph` environment to protected branches without required
reviewers so a merge automatically runs migrations, deploys the Worker, and
smoke-tests production.

### Database request limits

Production requires the Workers Paid plan. Queue reads and critical-path
projections process the dependency graph in the Worker and exceed the Free
plan's 10 ms CPU limit once the graph contains several hundred tickets. The
Wrangler config sets a 5-second per-request ceiling. A deployment to a Free
account must fail instead of silently running with a limit that returns
Cloudflare error 1102 under normal agent traffic.

The database migration sets a 5-second lock timeout, 15-second statement
timeout, and 10-second idle-in-transaction timeout on the dedicated
`work_graph_owner` role for the Work Graph database. On PostgreSQL 17 and later,
it also sets a 20-second transaction timeout. These limits sit below the CLI's
30-second request timeout. They give the Worker time to roll back an aborted
transaction and return HTTP 503 with `Retry-After: 1` instead of holding a
Hyperdrive connection until the client disconnects.

The Worker also maps transient connection capacity to HTTP 503. This includes
PostgreSQL `too_many_connections` and `cannot_connect_now`, plus Hyperdrive's
documented pool-acquisition and temporary infrastructure failures. Each 503
includes `Retry-After: 1`, an `X-Request-Id` correlation header, and the same
request ID in the JSON error. The Worker logs that ID with the request method,
path, and stable error code. It does not log database error text.

Lease claims are intentionally not replayable. If a transient database failure
occurs after a claim may have been committed, the Worker returns
`claim_outcome_uncertain` without `Retry-After` and tells the caller to inspect
the work item before claiming again.

### Route usage measurement

Each request emits one structured `request_usage` record with its normalized
route, database query count, result-row count, estimated database result bytes,
HTTP response bytes, and duration. The database estimate measures decoded row
values and excludes PostgreSQL protocol overhead. It is intended to compare
routes and trends rather than reconcile an invoice byte for byte.

The record never includes SQL, parameters, query strings, ticket IDs, database
values, headers, or exception text. Run `diagnostics:query` for a time window to
aggregate these records by method and route. Results are ordered by estimated
database transfer so the largest measured read path appears first.

The database client disables Postgres.js array-type discovery. Drizzle handles
the schema's built-in array columns, so each new Worker request avoids the
otherwise automatic `pg_catalog` query and its 300-plus returned rows.

Queue pages compute ordering, stage, scope, cursor, attention, and lease state
inside PostgreSQL and return only the requested page plus one lookahead row.
The read transaction uses `SET LOCAL jit = off`. PostgreSQL can otherwise
compile the recursive projection after overestimating its cost, even when the
bounded query runs in a few milliseconds. The setting ends with the
transaction and does not change a pooled Hyperdrive session. Rollback requires
only reverting the queue reader; there is no schema or database-role change.

### Display caching

The CLI opts in with `X-Work-Graph-Cache: read`. Use `refresh` to replace a
cached response. Ordinary API traffic, controller reads and production smoke
checks stay live. Authorization runs before every edge lookup. The named
Cloudflare cache partitions JSON by caller, URL and Worker version. Only the
issue time, validity times and token ID may rotate across otherwise identical
Access service assertions. Authorization still runs before every lookup. API writes
rotate an opaque generation at `api-cache/v1/generation` in the existing R2 bucket.
The bucket receives no cached ticket bodies. Invalidation failures log a warning
and entries expire normally. Direct database and observer writes rely on expiry.
A local CLI hit does not contact Access. Use a private cache directory.

### Scheduled analytics export

The Worker runs a scheduled export at minute 23 every six hours. Each run processes
up to ten batches to reach the initial watermark. Each batch reads
at most `ANALYTICS_BATCH_SIZE` committed events above the R2 checkpoint. It
fixes the database watermark before reading the range, so commits made during
a batch can be picked up by a later batch. Sequence gaps do not stop a batch.

The exporter writes redacted NDJSON events and a current inherited-scope
snapshot under `work-state/v1/`. It writes a complete manifest after both data
objects and advances `checkpoint.json` last with an ETag condition. A retry
validates an existing manifest and its checksums before advancing the missing
checkpoint. Event objects contain no attention text, resolution text, note
contents, worker IDs, prompts, tokens, logs, or model calls. Work notes retain
only their lease ID and kind marker.

Each scheduled invocation logs event and scope row counts, object bytes,
duration, database query count, returned row count, and estimated database
bytes. It also logs the fixed source watermark and checkpoint lag. The record
contains no SQL, credentials, event fields, or object bodies.
Failures include one fixed `reason`: `checkpoint_conflict`,
`checkpoint_schema_invalid`, `configuration_invalid`, `dependency_failure`,
`event_schema_invalid`, `immutable_object_conflict`,
`manifest_range_conflict`, `manifest_schema_invalid`,
`published_object_invalid`, or `source_range_invalid`. The log never includes
the caught error message.
The infrastructure guide defines the separate read-only report credential and
the manifest-only reader rule.

The settings belong to the database role rather than a Worker session.
Hyperdrive uses transaction pooling and does not support arbitrary per-session
state. Apply migrations before deploying the Worker, then restart the
Hyperdrive pool so every origin connection picks up the new role defaults. Run
the production smoke test afterward.

To roll back, reset `lock_timeout`, `statement_timeout`,
`idle_in_transaction_session_timeout`, and `transaction_timeout` for
`work_graph_owner` in the `work_graph` database. Restart Hyperdrive, revert the
Worker error mapping, deploy, and run the production smoke test.

```sql
ALTER ROLE work_graph_owner IN DATABASE work_graph RESET lock_timeout;
ALTER ROLE work_graph_owner IN DATABASE work_graph RESET statement_timeout;
ALTER ROLE work_graph_owner IN DATABASE work_graph
  RESET idle_in_transaction_session_timeout;
-- PostgreSQL 17 and later only:
ALTER ROLE work_graph_owner IN DATABASE work_graph RESET transaction_timeout;
```

## Client use

The CLI loads the production Doppler config automatically when its API URL is
not already set. The equivalent explicit invocation is:

```bash
doppler run --project work-graph --config prd_work_graph -- work-graph ready
```

Do not copy the Access pair into shell startup files. The CLI refuses to send
it to an origin outside `WORK_GRAPH_CF_ACCESS_ALLOWED_ORIGINS` and refuses HTTP
redirects.

MCP clients use the Streamable HTTP endpoint at `/mcp` on the same origin.
Cloudflare Access protects that endpoint with the service's existing policy.
The adapter is stateless and delegates tool calls to the canonical REST
application in the same Worker invocation. It does not access the database or
implement separate queue, claim, fencing, pagination, or error rules.

`GET /api/work-items` accepts `initiativeId`, `projectId`, and `parentId`
filters. `POST /api/leases` accepts the same filters when it selects the next
ticket. The service computes global priority first, then filters that order.
`PUT /api/work-items/{workItemId}/scheduling-scope` assigns an existing root
ticket to an initiative and project; descendants inherit the assignment.
`PUT /api/work-items/{workItemId}/parent` replaces the ticket's parent. Send a
null `parentId` to detach it to the graph root. The operation preserves the
ticket and its history, and rejects cycles across hierarchy and dependency
edges.

`GET /api/work-items/{workItemId}/evidence` returns immutable delivery-evidence
observations correlated through the ticket's pull requests. Records include
provider identity, kind, state, commit, environment, source URL, provider and
ingestion times, correlation fields, and a `current` marker. Use
`currentOnly=true` for the current projection and `nextCursor` for the next
page. `GET /api/work-items/{workItemId}/completion-candidate` returns the latest
evaluation with its policy revision, or null before the first evaluation.
Current evidence also appears after the normal records in claim context.

Knowledge-scope lists and relationship lists return active scopes by default.
Pass `includeArchived=true` for an audit view. Send `POST` to
`/api/knowledge-scopes/{knowledgeScopeId}/archival` to archive a scope with a
reason after checking that it schedules no open work. `DELETE` on the same URL
restores it at the median active rank. Source snapshot updates preserve the
Work Graph-owned lifecycle.

## Note history

`POST /api/work-items/{workItemId}/notes` records lease-fenced notes while work
is active. `POST /api/work-items/{workItemId}/comments` appends attributed
discussion only after release. Both forms are append-only and appear in the
notes collection. A comment does not change the work-item row, the release
event or its evidence, or any lease. Cloudflare Access rejects unauthenticated
and unauthorized requests before they reach the Worker with HTTP 401 or 403.

## Production diagnostics

See [the incident runbook](../../docs/runbooks/work-graph-production-observability.md) for the dedicated diagnostic token,
historical 5XX queries, Hyperdrive correlation, retention, and scheduled health
checks.
