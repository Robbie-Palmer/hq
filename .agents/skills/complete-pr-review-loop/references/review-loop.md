# Complete the PR review loop

Prepare completed work, publish a draft PR, and stay with it until it is ready
for human review. Do not merge unless the user explicitly asks.

## Before opening the PR

Do not use the PR as the first test run.

1. Sync with the intended base and inspect the full diff.
2. Match tests to the changed behavior. Use unit tests for isolated logic,
   integration tests for boundaries, and Playwright for browser workflows that
   lower-level tests cannot cover.
3. Run the relevant local tasks from `AGENTS.md`, including coverage for each
   affected project. Match CI and SonarQube locally where possible. This
   repository requires at least 80% coverage on new code.
4. Fix local failures. If infrastructure prevents a check from running, record
   the limitation. Do not open a PR to discover a predictable test or coverage
   failure.

Commit only the intended work, push it, and open or reuse a draft PR. Include an
accurate summary, validation results, and any specific QA need.

## Write PR descriptions from files

Write the PR description as a Markdown file, then pass it to GitHub with
`gh pr create --body-file <path>` or `gh pr edit --body-file <path>`. Do not put
a multiline description in an inline shell argument. Markdown backticks can
run as command substitutions, and `\n` inside an ordinary quoted argument can
reach GitHub as literal text.

If `gh pr edit` fails while querying deprecated Projects Classic metadata, use
`gh api --method PATCH repos/<owner>/<repo>/pulls/<number> -F body=@<path>`.
This fallback also reads the body from the file without shell interpolation.

After creating or editing a PR, fetch the stored body once with `gh pr view`
and inspect the rendered text. Fix literal `\n` sequences, ANSI control
characters, captured command output, or damaged Markdown before starting the
review cycle. Preserve repository-managed marker blocks when editing an
existing description.

## Review cycle

After a push or PR state change, wait roughly 3 to 5 minutes before taking one
current-state snapshot. Do not live-poll. For a slow or rate-limited reviewer,
schedule one later check if the review is likely to add value. Otherwise report
the limitation.

Inspect:

- CI failures and expected skips;
- review comments, change requests, and unresolved threads;
- SonarQube's gate, issues, and hotspots; and
- rolling bot comments that may have changed in place.

Treat results as stale after a push. Trust GitHub's association between checks
and the PR head unless recent changes or conflicting evidence create a real
staleness risk. If the SonarQube decoration is missing or lacks detail, query
`https://sonarcloud.io` for project `Robbie-Palmer_personal-site`.

Classify each finding as a true issue, worthwhile nit, stale or duplicate, or
false positive. Fix true issues, add regression coverage, and give concise
evidence when rejecting a finding. Batch coherent fixes, rerun local checks,
push, and repeat the cycle. Avoid code churn for reviewer preference alone.

For every stateful AI-review thread, reply with exactly one disposition before
resolving it:

- `/ai-review confirm-fixed <evidence>` after the pushed fix passes a
  current-head replay;
- `/ai-review acknowledge <reason>` for accepted or deferred issues; or
- `/ai-review reject <reason>` for false, invalid, stale, or duplicate findings.

Keep legitimate unfinished findings open. Once you post a disposition with its
evidence or explanation, resolve the thread and continue. Do not wait for the
bot to acknowledge the reply or react to it. Use the finding-ID form from the
rolling comment only when GitHub could not create a diff thread.

## Preview QA

Use automated tests to prove objective behavior. Do not use computer control or
screenshots to repeat unit, integration, or Playwright checks.

Use manual browser control only when automated assertions cannot settle a
subjective design question, such as ambiguous layout, visual balance,
animation, or responsive nuance. Check the smallest relevant path. Take
screenshots only when they help judge or report that question.

Use only the preview access methods documented in `AGENTS.md`. Its exact,
config-scoped `doppler run` command is an allowed local access path. Do not
inspect Doppler, list or read credential values, search the repository for them,
or use another config. In T3 Code, use the shared browser's existing Cloudflare
session for manual QA. If the documented command or browser session is
unavailable, report the limit and stop preview QA. Never expose credentials.

If justified preview QA needs sign-in, seeded data, the API Worker, or
ingestion, add `preview:backend` and comment exactly `/preview-backend`.

## Draft and ready phases

For PRs confined to Personal Finance application source or tests, choose
the sign-off path before opening the draft or pushing a new head.

If Vector is busy or off limits, or the user requests hosted checks, put
`<!-- finance-ci: hosted -->` on its own line in the PR body before that
event. Preserve the marker across edits while it applies.
With the marker present, skip both sign-off commands, leave Vector alone
and wait for hosted CI and SonarQube. Editing the body alone does not
restart CI. Remove the marker before a later push to resume local sign-off.

Otherwise, submit
`mise //:finance:signoff:submit -- NUMBER` immediately after pushing the draft
or updating its head when the repository variable `HQ_SIGNOFF_APP_ID`
is enabled. Run `mise //:finance:signoff:verify -- NUMBER` before marking it
ready and again before handoff. Only successful verification of the current
head and base replaces the wait for duplicate finance jobs in both phases.
Keep the hosted UI conventions and Chromium checks, plus the shared-site
job when selected by the affected projects workflow. For verified finance
PRs, report the actual SonarQube state at both phases.
An outstanding scan remains pending and may finish asynchronously. Never
describe it as passing. Investigate any reported failure or finding. Continue
review and preview QA. Respect
any separately required repository checks. If verification is unavailable,
stale or outside scope, follow the normal hosted path below. Fix any failed
App result before handoff.

Keep the PR in draft until required checks and SonarQube pass, expected skips
are understood, draft-visible reviews are settled, any justified preview QA
passes, and all fixes are pushed. Refresh once for late feedback, then mark it
ready for review.

Wait for ready-only reviewers and the automatic custom AI review, then repeat
the review cycle. The custom reviewer overwrites the top-level comment marked
`<!-- stateful-ai-code-review -->`, so fetch it again after each run.

Request another review with exactly `/ai-review` only when the head changed
after the latest completed custom review. Do not pay for another run when the
head is unchanged or only nits, stale findings, duplicates, or false positives
remain. If a run lacks model coverage or credits, report the limitation.

## Completion gate

Finish when the PR is ready for review and:

- CI and SonarQube pass or the verified Personal Finance exception applies
  with outstanding asynchronous analysis explicitly identified;
- no true SonarQube, reviewer, or custom-review finding remains;
- any justified preview QA is complete;
- remaining nits and false positives have explicit dispositions; and
- no fix is uncommitted or unpushed.

Report the PR URL, final commit, validation and QA status, review rounds, and
material limitations. Leave the PR for human merge.
