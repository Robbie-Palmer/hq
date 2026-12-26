# Agent Coordinator T3 Code image delivery contract

This contract governs dependency vulnerability fixes whose affected manifest is
`homelab/images/t3-code/package-lock.json` and whose production effect is the
shared `ghcr.io/robbie-palmer/t3-code` image. The delivery targets are the
`t3-code` deployments in the `remote-development` and `vector-development` K3s
clusters. The checked-in image tag must be the same in the image build task and
every target manifest before rollout.

Use another delivery contract when the fix changes a service that does not run
in the T3 Code image. Request attention if the change requires a host rebuild,
data migration, credential change, or a third production target.

## Delivery gates

### Local checks

Start from a clean worktree. Apply the smallest dependency update that fixes all
open advisories for the affected package. Use one new image tag for the release.
Do not overwrite or reuse a tag that has already been published.

Run these checks before publishing or updating the pull request:

```bash
mise //homelab:t3-image-build-check
mise //homelab:k3s-test-remote
mise //homelab:k3s-render-remote
mise //homelab:k3s-render-vector
mise //homelab:vector-static-check
mise //:lint:actions
mise //:lint:markdown:check -- \
  AGENTS.md \
  docs/runbooks/agent-coordinator-hq-delivery.md \
  docs/runbooks/agent-coordinator-t3-code-image-delivery.md
```

From `homelab/images/t3-code`, also run the lockfile-only dependency checks
through mise and record the affected package's resolved version:

```bash
mise x -- npm ls --package-lock-only --all <package> --json
mise x -- npm audit --package-lock-only --ignore-scripts --json
```

The audit must report no remaining vulnerability covered by the incident. Do
not replace a failed check with an exclusion, generated-file edit, or weaker
command.

### Branch and review policy

Use a controller-owned non-default branch and a pull request. Read the live
repository rules before merge:

```bash
gh api repos/Robbie-Palmer/hq/rulesets
gh api repos/Robbie-Palmer/hq/rulesets/9014555
gh repo view Robbie-Palmer/hq \
  --json defaultBranchRef,mergeCommitAllowed,rebaseMergeAllowed,squashMergeAllowed
```

The active policy allows only a squash merge. Merge only after every triggered
check finishes successfully and every actionable review finding is resolved.
Never bypass the ruleset, dismiss a review, weaken a required check, or mark a
check successful. Live policy wins if it becomes stricter.

The pull request `t3-code image` workflow must pass on the exact stable head.
Record the head revision, proposed image tag, fixed package version, local
commands, and results in the pull request before merge.

## Publish and rollout

The push to `main` must trigger `.github/workflows/t3-code-image.yml`. The
terminal `publish` job must have `headSha` equal to the squash merge revision,
build and check the image, and publish the new tag to GHCR. If path filtering
does not create a run, dispatch that same checked-in workflow on `main` and
record why.

Resolve the published manifest digest before deployment. The tag must resolve
to one digest for the target architecture. Record the tag and digest. Stop if
the tag is absent, resolves to an unexpected image, or differs from the image
tested by the workflow.

Roll out one cluster at a time:

1. Treat `remote-development` as the canary. Fetch its guarded kubeconfig, run
   the server-side dry run, then run `mise //homelab:t3-image-deploy-remote`.
   That task must observe an idle T3 runtime before applying the overlay. Run
   `mise //homelab:remote-health` after the rollout.
2. Inspect the canary deployment, pod, T3 endpoint, and affected package. The
   deployment must use the proposed tag and published digest. Every container
   must be ready, the pod must have no rollout restart, and the package must
   resolve to the fixed version.
3. Roll out `vector-development` only after the canary passes and an operator
   with the guarded Vector kubeconfig confirms that active T3 work can be
   interrupted or has become idle. Run `mise //homelab:k3s-dry-run-vector`,
   `mise //homelab:k3s-deploy-vector`, `mise //homelab:vector-health`, and
   `mise //homelab:vector-agent-auth-health`.
4. Inspect the latest Vector pod. The T3 server, controller token issuer, and
   severe-vulnerability controller must be ready on the proposed image digest.
   Record container restart counts and the controller's next successful
   reconciliation. A second reconciliation must reuse the same incident and
   worker identities without creating duplicate work.

Do not enable or recreate the retired GitHub webhook or T3 scheduled webhook
task. The production controller is the checked-in polling sidecar.

## Production proof and incident completion

Success requires all of this evidence:

1. The pull request is squash-merged and identifies the merge revision.
2. The image workflow succeeds for that revision and publishes the proposed
   tag. The recorded GHCR digest matches both deployed clusters.
3. The remote canary and Vector health checks pass after their rollouts.
4. Each running image resolves the affected package to a non-vulnerable version.
5. Two consecutive Vector controller reconciliations preserve deterministic
   incident and worker identities and create no duplicate incident, lease, or
   thread.
6. GitHub closes every Dependabot alert covered by the fix, or still reports an
   alert open for a documented propagation delay. Never dismiss an alert as a
   substitute for a fix.

Record the PR URL, merge revision, image workflow URL, tag and digest, both
cluster rollout timestamps, health results, package checks, controller
idempotency proof, and current alert states in each incident's Work Graph note.
Release an incident only after all required evidence exists.

## Failed rollout and rollback

Stop after a failed remote canary. Do not continue to Vector. If the service is
still reachable and a bounded repair is clear, repair it on a new branch and
repeat every gate. Otherwise restore the previous checked-in image tag, apply
the remote overlay through the same idle guard, and rerun remote health.

If Vector fails after the canary passed, restore the previous checked-in tag
through the guarded Vector dry run and deploy tasks, then rerun Vector health
and agent authentication health. Use the last tag and digest with recorded
passing health evidence. Never republish an old tag or choose between ambiguous
rollback images.

A rollback can reintroduce the vulnerability, so it contains the service
failure but does not complete the incident. Open or update the repair pull
request immediately. Record the failed tag and digest, rollback tag and digest,
cluster, timestamps, commands, health results, and remaining exposure in Work
Graph.

One failed recovery attempt, an ambiguous rollback target, or a newer rollout
that may be serving traffic requires a blocking attention request.

## Authority and attention

For an admitted T3 Code image incident, a worker may update the affected image
manifest and lockfile, assign one new image tag, update checked-in consumers of
that tag, push its branch, open and update a pull request, respond to review,
squash-merge after the gates pass, let the checked-in workflow publish the
image, and run the guarded rollout and rollback tasks named in this contract.

The worker may not overwrite an existing image tag, publish from a local
checkout, deploy an unmerged revision, bypass an idle or context guard, expose
or rotate credentials, change branch or environment protections, dismiss an
alert, enable webhook orchestration, or deploy another service. Vector rollout
also requires an operator with the guarded kubeconfig to confirm the maintenance
window after the remote canary passes.

Request blocking attention when access, policy, image provenance, target
identity, idleness, validation, or rollback evidence is missing. Ask for one
specific decision or permission and preserve the evidence already gathered.
