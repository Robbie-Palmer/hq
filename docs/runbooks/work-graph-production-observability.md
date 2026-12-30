# Production diagnostics

Work Graph uses Cloudflare Workers Logs for incident investigation and
Hyperdrive GraphQL analytics for database correlation. Run the commands from
the repository root. All diagnostic requests go to `api.cloudflare.com`.

## Diagnostic access

The dedicated `CLOUDFLARE_DIAGNOSTICS_API_TOKEN` lives in Doppler config
`work-graph/prd_work_graph` and the GitHub `production-work-graph` environment.
See [infrastructure prerequisites](../../infra/work-graph/README.md#diagnostic-access)
for the declared permissions and bootstrap-authority prerequisites. Do not
create or rotate this token in the Cloudflare dashboard.

Use the `Work Graph diagnostics token` workflow for lifecycle changes:

- `plan` prints the checked-in token name, account binding, permissions,
  consumers, and verification task without reading credentials.
- `reconcile` adopts the repository-owned lifecycle. It reuses a conformant
  managed token or replaces the older manual token with overlap.
- `rotate` always creates a new candidate. The workflow keeps prior tokens
  active until the production consumer completes both historical queries.
- `retire` removes both consumers before revoking all tokens with the declared
  name and requires the exact token name as confirmation.

If prepare or verification fails, rerun the same operation after correcting the
reported provider or query failure. Do not revoke the candidate or older token
by hand. The retry uses the public managed token ID when possible and cleans up
same-name orphans only after a verified handoff.

The diagnostic helper loads Doppler if the dedicated token is absent. In CI,
all required values come from environment secrets. Missing credentials, API
errors, and unexpected response schemas fail the query instead of recording
a healthy result.

## Reproduce an incident query

```sh
mise //workers/work-graph-api:diagnostics:query -- \
  --from 2026-09-30T21:00:00Z --to 2026-09-30T22:00:00Z
```

The query selects structured per-route usage records, native invocation events
with HTTP status `>= 500` and `< 600`, and structured application error records
in the same time window.
The Hyperdrive query is GraphQL and lives in
[`hyperdrive-pools.graphql`](../../workers/work-graph-api/queries/hyperdrive-pools.graphql).
The diagnostic helper loads that file directly. Workers Logs uses the telemetry
API's JSON filter format, constructed in
[`diagnostics.ts`](../../workers/work-graph-api/src/diagnostics.ts).

Check GraphQL syntax, lint rules, and formatting with:

```sh
mise //workers/work-graph-api:lint:queries
```

This check also runs in API CI. It does not validate Cloudflare's remote schema;
the live diagnostic query checks API compatibility.

The GraphQL query selects Hyperdrive pool size, waiting clients, available
slots, and failed queries for the production Hyperdrive configuration over
that exact window.
Output includes `usageByRoute`, sanitized application records, and pool metrics.
Route usage reports request count, database query count, result-row count,
estimated database result bytes, response bytes, total duration, and the first
and last observation timestamps. The byte estimate measures decoded row values
and excludes PostgreSQL protocol overhead, so use it to rank routes and compare
time windows rather than reconcile Neon billing exactly. Output does not print
native URLs, headers, stacks, SQL, parameters, database values, ticket IDs, or
historical exception messages.

Match the CLI's `X-Request-Id` response header to `errors[].requestId`.
The record's `invocationId` links it to Cloudflare's native request identifier.
Use the timestamp to narrow Hyperdrive metrics around that failure and compare
waiting clients with pool capacity. Hyperdrive metrics aggregate by location;
they do not identify an individual SQL request. `workerVersion` identifies
the deployed Worker version, and `route` uses the registered route template
rather than a ticket identifier supplied in the URL.

Each event query returns at most 2,000 records. If `truncated` is true, counts
are lower bounds. Split the window and query again until each result is below
the limit. The default query window is the last 15 minutes.

For investigations in the Cloudflare dashboard, open Workers Observability,
filter `$metadata.service = work-graph-api`, then
`$workers.event.response.status >= 500` and `< 600`. Match the native invocation
ID to the structured record. Old records can contain raw exception messages;
avoid copying them into issues or Work Graph notes. Native invocation metadata
can also contain URLs. Keep credentials out of request URLs.

## Retention and export decision

Work Graph requires the Workers Paid plan. Cloudflare retains its Worker logs
for seven days. The Worker config explicitly enables invocation logs and a
sampling rate of 1 so normal traffic is not sampled. Cloudflare's account-wide
daily log limit can still force sampling. Hyperdrive metrics retain 31 days.
See [Workers Logs retention](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
and [Hyperdrive metrics](https://developers.cloudflare.com/hyperdrive/observability/metrics/).

Keep Cloudflare retention for this workflow. Scheduled checks detect failures
while logs are available, and incident notes preserve request IDs, version,
classification, timestamps, and a summary of pool metrics. PostHog export adds
another credential and failure path without a current cross-service tracing
requirement. Revisit export when investigations need logs older than seven
days or a trace spanning Work Graph and another service. The shared
`observability` package can export OTLP/protobuf to PostHog if that need arises.

## Monitoring and response

`Work Graph production health` runs every 15 minutes and can run manually.
Its diagnostic window spans 30 minutes to overlap adjacent runs.
The diagnostic step exits 1 if the window contains HTTP 5XX, an application
error record, a Hyperdrive query error, or sustained waiting at pool capacity.
The capacity threshold requires average waiting clients of at least one and
peak open connections at the configured pool maximum. Brief waiting remains
in the diagnostic output. Exit 2 means the monitor itself failed. Both fail the workflow.
Manual runs and scheduled checks at 00:22, 06:22, 12:22 and 18:22 UTC exercise the Access boundary
and queue reads. The smoke step runs even if diagnostics fail. Deployments
also run it. The other scheduled runs query Cloudflare telemetry only.
The health job suppresses GitHub deployment records, and the observer skips
its scheduled workflow events so passive checks do not wake Neon indirectly.
The six-hour check is close to the analytics export at minute 23, though GitHub
may delay it. An outage without traffic may go undetected until the next smoke test.

GitHub Actions schedules can be delayed. Workflow failure notifications are
GitHub's existing notification mechanism; operators must enable notifications
for failed workflows. The checks run periodically. Use a paging service if real-time alerts become necessary.
A green run with empty metrics means no matching observations. Check the most
recent smoke step for end-to-end availability.

To verify compute savings, compare equal windows of complete UTC days in
[Neon consumption history](https://neon.com/docs/introduction/usage-calculations).
Filter by the Work Graph project and divide `compute_unit_seconds` by 3,600 for
CU-hours. Compare quiet days separately from days with heavy GitHub activity.
Check other projects before attributing an organization spending alert to Work
Graph. A faster query may leave the same five-minute idle window on Launch.

If the database stays awake during quiet hours, compare the request count for
`GET /api/work-items` with the severe-vulnerability controller logs. The controller
checks GitHub every 15 minutes. It should read the incident queue at most once per
cycle and skip Work Graph entirely when no alert requires a worker. An older
controller process can keep polling even after the API Worker is deployed.
Verify the controller checkout and running revision separately from the Worker.
During active incidents, queue reads are expected because admission depends on
current leases and incident state.

On a failed run:

1. Inspect which step failed. Treat diagnostic permission or schema failures
   as broken monitoring and repair them before declaring production healthy.
2. Run the incident query for the failure window. If records are truncated,
   split the window. Preserve the sanitized output in an incident note.
3. For `database_capacity`, inspect waiting clients and available pool slots.
   Check long transactions and held connections before increasing the limit.
4. For a failed smoke test, inspect its HTTP status and correlation identifier,
   then compare the deployed version with the most recent successful deploy.
5. After mitigation, run both checks manually:

   ```sh
   mise //workers/work-graph-api:diagnostics:monitor
   mise //workers/work-graph-api:smoke:production
   ```

Do not create deliberate 5XX traffic in production to test this monitor.
Regression tests cover each failure signal, sanitization, and API failures:

```sh
mise //workers/work-graph-api:diagnostics:test
mise //workers/work-graph-api:test
```

## Compare compute and traffic for a UTC hour

Run this on demand with Doppler access to the Work Graph runtime and infrastructure
configs. It uses Neon consumption history and Cloudflare telemetry without opening
a Postgres connection. Omit the timestamp to leave one full hour for billing data
to arrive. Missing billing data fails the query instead of showing zero usage.

```bash
mise //workers/work-graph-api:diagnostics:compute -- 2026-12-29T11:00:00Z
```

Compare measured CU-hours with the count of UTC minutes containing API queries,
route totals, observer deliveries, analytics exports and Hyperdrive pool pressure.
Several callers can share one active compute interval. These counts cannot assign
a precise cost to a single route. Treat truncated windows as incomplete. Cache hit,
miss and refresh counts only cover Workers that emit cache status. A local CLI
hit produces no Worker event. The monitor does not require access to Neon billing.
