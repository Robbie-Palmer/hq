# Agent Coordinator `hq` delivery contract

This contract covers admitted dependency vulnerability fixes in `Robbie-Palmer/hq`.
An admitted worker may prepare, test, and open a draft pull request on a
non-default branch without separate approval. Reuse a suitable Renovate pull
request when available. Otherwise publish the smallest safe fix. An outstanding
rollout decision can remain documented on the draft while review proceeds.

Trace each affected dependency path in the lockfile to its build or runtime
consumer. For a shared lockfile fix, identify every affected production target
and distinguish build and test tooling from dependencies shipped at runtime.
In the pull request, name the checks, rollout path, production probe, and
rollback path for each target. Record the dependency or artifact evidence when
a consumer does not need a production rollout. Fixes to the shared T3 Code image
also follow the [T3 Code image delivery contract](agent-coordinator-t3-code-image-delivery.md).

## Delivery gates

### Local checks

Run the owning projects' mise checks from a clean worktree before publishing or
updating the pull request. Verify that a frozen install resolves a fixed version
on each affected path. Run `mise //:lint:actions` and
`mise //:lint:markdown:check -- AGENTS.md docs/runbooks/agent-coordinator-hq-delivery.md`.
For changes affecting the personal-site UI or its tooling, also run:

```bash
mise //ui:check
NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder mise //ui:build
mise //ui:delivery:test
mise //ui:delivery:test:coverage
```

Record every command and result in the pull request. Do not replace a failed
check with an exclusion, generated-file edit, or weaker command.

### Branch and review policy

The active `main` ruleset requires a pull request, blocks deletion and
non-fast-forward updates, allows only squash merges, and requires zero approving
reviews. Repository settings disable merge commits and rebase merges. The
personal-project policy permits an agent to merge without routine
human approval, but only after all triggered checks finish successfully and all
actionable review findings are resolved.

Read the live rules before each merge:

```bash
gh api repos/Robbie-Palmer/hq/rulesets
gh api repos/Robbie-Palmer/hq/rulesets/9014555
gh repo view Robbie-Palmer/hq \
  --json defaultBranchRef,mergeCommitAllowed,rebaseMergeAllowed,squashMergeAllowed
```

Live policy wins if it becomes stricter. Stop and request attention if the
ruleset ID changes, the rules conflict, a required check cannot run, or the
agent lacks merge authority. Never use an administrator bypass, change the
ruleset, dismiss a review, or mark a check successful.

Use the repository's review loop until the head revision is stable. Then merge
with the only allowed method once the rollout and rollback paths are established
for every affected production target. A push to `main` can deploy immediately,
so settle any permission or coordination needed for those rollouts before merging.

```bash
gh pr merge <pr-number> --repo Robbie-Palmer/hq --squash --delete-branch
```

Read the pull request again and record its `mergeCommit.oid` as
`<merged-revision>`. Do not infer the merged revision from the former branch
head.

## Deployment and production proof

Deploy through the normal production path for each affected target. Use the
merged source or an artifact built from it. For GitHub Actions, subscribe through
the agent runtime and inspect the terminal run. Verify that its `headSha` is
`<merged-revision>`, its event is `push` or a recorded `workflow_dispatch`, and
the required deploy job ran successfully. Check the revision on `main` before
dispatching a branch-based workflow. If `main` moved, use an existing supported
exact-revision path or request attention rather than assuming the later revision
is equivalent. A cancelled, skipped, or superseded deploy does not prove delivery.

For each production target, record its deployed revision or artifact identity,
normal health results, and a check that exercises the affected path or verifies
the fixed dependency in the deployed artifact. Use benign operations for probes.
Build- and test-only paths are verified by their owning checks and dependency
resolution evidence. After all applicable production checks pass, recheck the
Dependabot alert. Require GitHub to close the alert or document a propagation
delay supported by the fixed default-branch dependency graph. Never dismiss an
alert as a substitute for a fix.

Record the PR URL, merged revision, rollout evidence URL or deployment ID for
each target, verification results, alert state, and UTC timestamps in Work Graph.
Release only after the evidence covers every applicable target. If no production
target is affected, record why along with the successful owning CI run. If the
ticket's completion policy requires a deployment, request a resolution for that
policy before releasing the ticket.

### Personal-site UI

The target is the Cloudflare Pages project `personal-site`, production branch
`main`, served at `https://robbiepalmer.me`.

A push to `main` that matches the path filters in UI CD builds and deploys the
site. If GitHub does not create that run for the merged revision, dispatch the
same checked-in workflow on `main`:

```bash
gh workflow run ui-cd.yml --repo Robbie-Palmer/hq --ref main
```

UI CD runs `mise //ui:smoke:production` after the Pages upload. The smoke test
uses unauthenticated `GET` requests only. It checks the HTML home page,
`/llms.txt`, and `/projects/agent-coordinator.md` on the fixed production origin.
The incident owner must add and run one vulnerability-specific production check
when the generic probes do not exercise an affected runtime dependency.

### Cloudflare Workers

Use the owning checked-in workflow, such as [AI review CD](../../.github/workflows/ai-review-cd.yml),
[Recipe Ingest CD](../../.github/workflows/recipe-ingest-cd.yml), or
[Recipe API CD](../../.github/workflows/recipe-api-cd.yml). Inspect the workflow's
path filters and production environment. If the root lockfile change does not
trigger a required deploy, use the workflow's supported dispatch on `main`.
Check the Worker version and the service-specific production probe. If the deploy
can run pending data migrations, establish the migration and recovery plan before
triggering it.

### Agent Coordinator vulnerability controller

The `severe-vulnerability-controller` container in the `t3-code` deployment on
`vector-development` installs dependencies from `/workspace/controller-hq`. The
checkout is refreshed by the `prepare-vulnerability-controller-checkout` init
container when a new pod starts. A lockfile change alone does not start a new
pod. Coordinate the rollout with an operator using the guarded Vector kubeconfig
and wait until active T3 work can be interrupted or is idle. Use the guarded
Vector deployment tasks (`mise //homelab:k3s-dry-run-vector` and
`mise //homelab:k3s-deploy-vector`) for manifest changes. If the pod template is
unchanged, the operator must arrange a restart of the `t3-code` deployment so
the init container runs again.

Run `mise //homelab:vector-health` and `mise //homelab:vector-agent-auth-health`
after rollout. Verify the controller checkout's Git SHA and the package version
resolved by the running sidecar. The refresh can retain the previous checkout
on failure, so pod readiness alone is insufficient. Record two successful
reconciliations and verify that they did not duplicate incidents or worker threads.

## Failed rollout and rollback

Prefer a bounded repair when the cause is clear, the service remains usable,
and the repair can pass the same gates promptly. Otherwise use the owning
service's rollback path and confirm that the failed revision is still active
before restoring the last verified healthy release. On shared dependency fixes,
track and verify recovery independently for each target. Request attention if
the rollback procedure or target is ambiguous.

For a checkout-only controller failure, revert the failed dependency change
through the normal pull-request gates. Have the Vector operator refresh the
deployment from the verified revert on `main` and repeat controller verification.
If production cannot wait for a source revert, request a guarded recovery plan
from the Vector operator. A healthy rollback can leave the vulnerability open.

### Personal-site rollback

Use the [UI production rollback](../../.github/workflows/ui-production-rollback.yml)
workflow and select the most recent UI CD revision that passed production
validation before the failed revision:

```bash
gh workflow run ui-production-rollback.yml \
  --repo Robbie-Palmer/hq \
  --ref main \
  -f failed_revision=<failed-40-character-revision> \
  -f target_revision=<known-good-40-character-revision> \
  -f incident=<work-graph-ticket-or-pr-url>
```

The workflow refuses to roll back if production no longer serves the failed
revision, if the target is not a successful production deployment from `main`,
or if either revision is malformed. It uses the Cloudflare Pages rollback API,
reruns the production smoke test, and records both outcomes in the workflow
summary. These guards prevent a delayed incident from replacing a newer
deployment.

A Pages rollback contains the incident but does not change `main`. Make the
source state durable immediately. Start from current `origin/main`, revert the
failed squash commit with `git revert <merged-revision>`, and open a pull request.
Run the same local checks, review loop, squash merge, deployment proof, and
production validation on that revert. Do not force-push `main` or delete a
migration to simulate a rollback.

Record the rollback run URL, selected target revision, smoke result, source
revert PR, and remaining risk in a Work Graph note. A failed rollback smoke test
is still an active incident. Try no second target unless the evidence makes the
choice unambiguous.

## Authority and attention

An admitted worker may edit code, push its branch, open and update a pull
request, respond to review, and squash-merge after the gates pass. It may use
the checked-in delivery paths within their existing permissions, inspect
production evidence available to it, and revert its own merged change. Any
operator-only rollout step stays with the operator for that target.

It may not bypass branch protection, alter required checks or environment
protections, expose or rotate credentials, dismiss the alert, perform destructive
data work, or choose among ambiguous rollback targets.

Missing access, a policy conflict, an unsafe fix, an ambiguous validation result,
or one failed recovery attempt requires a blocking attention request at the step
it prevents. Complete the authorized work first, including opening the draft
when a safe fix and its checks are ready. Name the specific target and the one
decision or permission needed. Preserve the evidence already gathered:

```bash
work-graph attention request <ticket> \
  --kind authority \
  --question "May this worker run UI production rollback for failed revision <sha> to verified revision <sha>?" \
  --note "PR <url>; failed UI CD <url>; failed smoke <result>; no newer production revision was present at <UTC time>."
```

Use `product_decision` instead of `authority` when two fixes or rollback targets
remain plausibly safe. Do not use `--non-blocking`, weaken a control, or dismiss
the alert to keep the incident moving.
