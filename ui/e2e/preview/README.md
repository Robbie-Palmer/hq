# Authenticated preview tests

These Playwright tests run against a deployed pull-request preview. Each test
gets fresh browser contexts, while API setup puts shared preview data into a
known state before the browser assertions begin. Cleanup restores any data the
test changes, so a retry or a later workflow run does not inherit a half-finished
state.

Wedding Planner navigation uses the deployed Pages UI with an isolated
Worker and PostgreSQL database on the runner. Each test registers a synthetic
owner through Better Auth, creates a fictional plan and reloads it before
testing navigation. The harness sends only the sign-up and plan requests to
loopback. It builds fresh headers with the Wedding Planner session cookie and
keeps Cloudflare Access credentials on the Pages origin. The database is
removed when the suite exits.

This covers the PR's UI against the trusted merge-base Worker. Wedding Planner
CI runs the same scenarios with the PR's own Worker and UI via
`mise run //ui:test:e2e:wedding:database`. Neither suite exercises the deployed
Wedding Planner proxy or live Google sign-in.

The Agent Auth test registers an agent, approves its delegated capabilities
through the real settings UI, reads seeded private data, and revokes the agent.
Agent calls use a separate browser context with no Better Auth user session.
The pantry tests use two isolated browser contexts so the household owner and
member have separate sessions. Each test changes a different pantry item, so
the files can run in parallel. The recipe PWA tests wait for a controlled page
reload and verify both private caches before disabling the network.

The preview deployment pipeline separately runs a direct Worker smoke test for
the realtime protocol, including the event resource, revision, operation ID,
and change kind. Keeping those checks out of this suite avoids making browser
QA the only evidence that the backend fan-out works.

Preview sign-in, Access priming, read-only capability calls, and idempotent
fixture setup retry transport failures and transient HTTP responses at most
three times. Each attempt has a 15-second timeout. Unsafe mutations and browser
assertions stay outside this retry loop. Playwright's `failOnFlakyTests` setting
remains enabled, so a whole-test retry still fails the workflow instead of
hiding a product race.

Realtime readiness also gets three bounded attempts. An unready socket is
closed so the application reconnects, while event and UI assertions remain
single-shot. CI uses two workers because the suite shares one preview API and
Durable Object namespace; higher concurrency turns fixture setup into a load
test of the preview tier.

The Agent Auth test leaves a revoked test agent and host in the disposable
preview database. The pantry and household-equipment tests restore the records
they change. The PWA tests only change browser-local storage and network
emulation. Do not point this suite at production.

## Run

The trusted follow-up workflow is the supported runner for this suite. Do not
run PR-controlled Playwright tests with `dev_agent` credentials in a local or
remote agent worktree. Those tests can read inherited environment variables.

For local HTTP QA, use the hostname-allowlisted fetch task instead:

```sh
doppler run --project personal-site --config dev_agent -- \
  mise run //:preview:fetch -- https://pr-123.personal-site-bu5.pages.dev/llms.txt
```

For subjective browser QA, use T3 Code's shared browser and its existing
Cloudflare account session.

PRs with a backend preview run this suite from a trusted follow-up workflow
after both the isolated backend and canonical Pages frontend finish deploying.
The workflow checks out the PR's merge base, so it uses trusted default-branch
tests that match the contracts inherited by that PR. The PR code runs only
inside the browser at the preview origin. The test process receives only the
preview Access credentials from the scoped `preview-agent-access` GitHub
environment. A failed run uploads screenshots and DOM snapshots for seven days.
Traces stay on the ephemeral runner because they can contain authentication
cookies.

The suite validates that the URL is the canonical PR alias for the configured
Pages host. It sends the Access credentials only on an exact-origin priming
request; subsequent page and WebSocket requests use the resulting Access
cookie, so the service-token headers cannot accompany third-party requests.

The preview must have its backend enabled and seeded preview scenarios. The
suite is not part of the generic UI check because it requires a deployed,
authenticated, mutable preview environment.
