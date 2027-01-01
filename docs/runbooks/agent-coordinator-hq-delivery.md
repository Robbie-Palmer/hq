# Agent Coordinator `hq` delivery contract

## Prepare and review

An admitted worker can open a dependency-fix PR without separate approval.
Reuse a suitable Renovate PR or publish the smallest safe fix on a non-default
branch. Document any rollout decision on the draft while review proceeds.
Link the implementation early with
`work-graph pr attach <incident> <url> --role implementation` so Work Graph
can collect review, check, merge and deployment evidence automatically.
If linking fails, keep working on the fix and include the URL at closeout.

Trace the affected lockfile paths to their consumers. In the PR, record the
fixed versions, owning mise checks, and rollout, verification, and recovery
paths for each affected production target. Use dependency or bundle evidence
to identify paths confined to build or test tooling. Verify the fix with a
frozen install and run the owning checks, Actions lint, and Markdown lint for
this runbook and [AGENTS.md](../../AGENTS.md). For the personal-site UI or its
tooling, also run `//ui:check`, `//ui:build` with
`NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder`, `//ui:delivery:test`, and
`//ui:delivery:test:coverage`. Record each result in the PR.

Follow the [PR review loop](../../.agents/skills/complete-pr-review-loop/references/review-loop.md).
Verify the live `main` ruleset
(`9014555`) and repository merge settings. An admitted worker can squash-merge
once all triggered checks pass, actionable findings are resolved, and rollout
and recovery are agreed for each target. Request attention if the ruleset ID
changes, rules conflict, or a check or required permission is unavailable.
Record the PR's actual squash commit SHA.

## Deploy and verify

Use each target's checked-in production workflow or operator procedure.
Verify the production environment, deployed revision or artifact, successful
deploy job, and normal health checks. Add a benign probe of the affected path
or verify the fixed version in the deployed artifact.

For GitHub Actions, check path filters and the production run triggered by
`push` or a documented `workflow_dispatch`. A cancelled, skipped, or superseded
run does not prove deployment. Check the active deployment before dispatching
another run. Never redeploy an older revision just to obtain a green run.

Accept the squash commit or a verified descendant. For a descendant, confirm
`git merge-base --is-ancestor <squash-sha> <deployed-sha>` succeeds and check
that the affected dependency paths still resolve to fixed versions in the
deployed revision or artifact. A later revert can preserve ancestry. Require
the same successful rollout and health checks in either case. If proof is
missing, deploy a verified fixed revision through the supported path or
request attention.

- **Personal site:** Use [UI CD](../../.github/workflows/ui-cd.yml) and its
  production smoke test. Use the
  [Pages rollback workflow](../../.github/workflows/ui-production-rollback.yml)
  for recovery.
- **Workers:** Use the [owning CD workflow](../../.github/workflows).
  Record the Worker version and service probe. Check for pending migrations
  and establish recovery before running a workflow that would apply them.
- **Vector controller checkout:** Work from a host outside the target pod
  and [verify the Vector context](../../homelab/scripts/require-kube-context.sh).
  Use the
  [T3 idle check](../../homelab/scripts/check-t3-idle.mjs) or obtain operator
  clearance to interrupt active work. Restart the `t3-code` deployment in the
  `t3-code` namespace to rerun the checkout init container. Check the new
  sidecar's `/workspace/controller-hq` SHA and resolved fixed version because
  the init container can retain the old checkout. Run `//homelab:vector-health`
  and `//homelab:vector-agent-auth-health`. Check two successful reconciliations
  for duplicate incidents or workers. See the
  [deployment manifest](../../kubernetes/apps/k3s/overlays/vector-development/workspaces/operator/deployment-patch.yaml)
  for the checkout and container configuration.
- **Shared T3 Code image:** Follow the
  [image delivery contract](agent-coordinator-t3-code-image-delivery.md).

Recheck Dependabot after production verification. One Work Graph note with
the PR, squash SHA, each target's deployed revision or artifact, proof links,
health results and final alert state is sufficient. Use the merge and
deployment evidence on `work-graph release`. Missing intermediate audit events
or an incomplete evaluation report do not delay verified remediation. Release
after every applicable target is proven and GitHub reports the alert fixed or
the fixed dependency graph supports a documented propagation delay. For a
build- or test-only fix, record the CI evidence and ask for a policy resolution
if Work Graph requires a deployment.

## Recover or request attention

Prefer a bounded repair while the service is usable. Otherwise verify the
failed version is still active, use the target's recovery procedure to restore
the last verified healthy release, and rerun its probes. Revert the failed
source change through the same PR gates when recovery rolls production back.
For a checkout-only Vector failure, refresh from the verified source revert.
Record recovery and remaining exposure in Work Graph.

Keep branch and environment protections in force. For missing access or
authority, ambiguous recovery, or one failed recovery attempt, use a blocking
`work-graph attention request`. Name the target, the one decision or permission
needed, and the evidence already available. Complete authorized PR work before
requesting a rollout decision. Leave Dependabot alert disposition to GitHub.
