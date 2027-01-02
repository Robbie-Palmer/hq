# Project generator

This package runs Copier inside an existing monorepo without giving a template
ownership of the repository. It implements the engine selected by
[ADR 028](../../ui/content/projects/personal-engineering-platform/adrs/028-copier-monorepo-scaffolding.mdx).
The resolved-profile adapter compiles the current platform contracts into the
engine plan. The repository root is the production `monorepo-project` Copier
template; its configuration selects `copier-templates/monorepo-project` as the
copy root. The initial template records the resolved blueprint and receipt
without claiming existing product files.

## Commands

Run the engine through mise from the repository root:

```sh
mise //:project:plan -- path/to/plan.yaml
mise //:project:dry-run -- path/to/plan.yaml
mise //:project:create -- path/to/plan.yaml
mise //:project:update -- path/to/plan.yaml
```

`plan` emits JSON containing the operation, changed paths, checks, and binary
Git patch. `dry-run` prints the patch. `create` and `update` apply the same patch
to the current checkout after every check passes.

Use the profile commands when the source is a versioned project profile rather
than a prebuilt engine plan:

```sh
mise //:project:profile:plan -- path/to/profile.yaml --effective-at 2026-10-21T00:00:00Z
mise //:project:profile:resolve -- path/to/profile.yaml --effective-at 2026-10-21T00:00:00Z
mise //:project:profile:adoption-plan -- path/to/profile.yaml --effective-at 2026-10-21T00:00:00Z
mise //:project:profile:reconcile -- path/to/profile.yaml --effective-at 2026-11-01T00:00:00Z
mise //:project:profile:reconcile:apply -- path/to/profile.yaml --effective-at 2026-11-01T00:00:00Z --reviewed-plan path/to/reconciliation.json
mise //:project:profile:dry-run -- path/to/profile.yaml --effective-at 2026-10-21T00:00:00Z
mise //:project:profile:create -- path/to/profile.yaml --effective-at 2026-10-21T00:00:00Z
mise //:project:profile:update -- path/to/profile.yaml --effective-at 2026-11-01T00:00:00Z --reviewed-plan path/to/reconciliation.json
```

These commands load the repository layout, platform manifest, Nix contract,
OpenTelemetry contract, and deployment maturity contract from the Personal
Engineering Platform project. The explicit instant selects dated platform
defaults. `--contracts`, `--registry`, `--repository`, and `--template-id`
replace their repository defaults when a test or migration needs another
input.

Project profile schema version 2 accepts checked workload definitions under
`capabilities.workloads`. Resolution validates every non-local target against
the deployment maturity contract before Copier receives blueprint version 3.
The blueprint retains the signed artifact digest, project identity, workload
intent, target extensions, and environment overlays.

Profile schema version 3 adds `capabilities.delivery_evidence`. Its versioned
contract binds stable component or workload identities to GitHub CI names and
production environments. The compiler resolves current source paths from the
profile and catalog, records shared-host membership, rejects conflicting
exclusive ownership, and emits blueprint version 4. Copier publishes the
resolved targets as catalog records. Profile version 1 remains valid and still
resolves to blueprint version 2. Version 2 remains valid and resolves to
blueprint version 3.

All profile versions accept `preview_links`, a list of user-facing names and
mount paths for browser UIs that do not own a `project-ui` component. Preview
automation combines these entries with `project-ui` component `name` and
`mount_path` fields. Validation rejects duplicate names and any mount path used
by both sources in one profile.

Use `standalone-ui` for a separately deployed Next.js app in the shared UI
workspace. Its source lives in `ui/{project}` during migration. Supply a
`task_namespace` such as `finance` to select app-specific build, clean, test
and typecheck tasks. Installation, formatting and linting remain shared.
Standalone apps have no shared-site mount path or preview link.

Profiles that own a stateful serverless service can declare
`rollout.stateful_operations`. The contract names repository mise hooks,
protected GitHub environments, and redacted `doppler://project/config`
references. Copier writes the operation dispatcher, workflow callers, runbook,
secret handoff checkpoints, and rollout evidence schema into the project's
Terraform component. The shared reusable workflow remains repository-owned.
The generator never writes credential values or invokes a provider.

Set `project.published: false` for an internal fixture. Copier still records
its resolved blueprint and owns its declared component paths, but it does not
add the fixture to the public repository-layout or platform catalogs and does
not claim a project-content directory.

`profile:resolve` prints the complete non-secret blueprint consumed by Copier
and the versioned Terraform module library. Save that output only when a
reviewed infrastructure plan needs a stable input. Regenerate it from the same
profile and effective instant before reusing it.

`profile:adoption-plan` is for an existing project that has no Copier answers
file. It renders the pinned template in an empty temporary directory, then
compares that render with a snapshot of the checkout. The JSON result marks
template files as matching, adoptable, conflicting, or outside declared
ownership. Checkout-only files beneath an owned path are preserved as local
files. Shared-manifest edits, resolved profile overrides, task exceptions, and
the future receipt are listed separately. The command never changes the
checkout and reports `readyToAdopt: false` when a template file would overwrite
different content or escape declared ownership.

`profile:reconcile` compares the blueprint in an existing receipt with the
profile resolved at a later instant. Its JSON separates added, removed, and
replaced policies and defaults. Active project overrides remain visible as
manual decisions. The candidate includes the checked repository patch and a
digest over the repository revision, semantic changes, template revision, and
patch.

Save and review that JSON before running `profile:reconcile:apply`. Apply
rebuilds the plan and accepts it only when the digest still matches. A changed
checkout, profile, contract, template, or generated patch invalidates the
review. Receipt and typed shared-manifest edits count as automatic changes.
Other generated files count as migrations, including every infrastructure
path. `profile:update` is an alias for the same reviewed apply operation and
also requires `--reviewed-plan`.

Secret and identity bootstrap uses a separate versioned contract. Run
`mise //:project:secret-bootstrap:plan -- <plan.yaml>` to inspect a redacted
handoff, then `mise //:project:secret-bootstrap:apply -- <plan.yaml>` to resume
it. A manual provider action must be acknowledged with
`--acknowledge <checkpoint-id>` before the command moves its dependent value.
Plans that create Cloudflare account-owned tokens use the built-in
`cloudflare-account-token` extension. Run
`mise //:project:secret-bootstrap:conformance -- <plan.yaml>` before apply to
check the bootstrap token and declared permission groups without creating a
token.
For the managed Worker-secret handoff token, run
`mise //:project:secret-bootstrap:handoff:conformance -- <plan.yaml>` to inspect
its exact policy through the separate token-provisioner credential. Run
`mise //:project:secret-bootstrap:handoff:proof -- <plan.yaml>` only in the
protected bootstrap environment. The proof creates a fixed disposable Worker,
writes one generated secret, checks only its name and type, and deletes the
Worker before returning.
See the [runbook](../../docs/runbooks/project-secret-bootstrap.md) and the
[example plan](../../infra/project-modules/examples/secret-bootstrap.yaml).

Keeping this contract separate matters. Project profiles and Copier receipts
stay deterministic and non-secret, while the resume file records only plan,
checkpoint, and completion IDs.

Profiles track newer defaults unless they state otherwise:

```yaml
reconciliation:
  mode: tracking
  defer:
    effective_at: "2026-11-01T00:00:00Z"
    reason: "Wait for the current migration window to close."
```

The defer record applies only to that exact target instant. Remove it or choose
a later instant to resume tracking. A completed project can stop updates:

```yaml
reconciliation:
  mode: frozen
  frozen_at: "2026-10-21T00:00:00Z"
  reason: "The project is complete and keeps its last accepted stack."
```

Frozen and deferred plans report the semantic differences but do not render,
check, or apply a candidate patch.

The default template registry is
`ui/content/projects/personal-engineering-platform/project-template-sources.yaml`.
Plans select a template ID from that registry. They cannot provide a template
URL or executable command. Profile commands also require the selected registry
entry to pin a full Git revision. Template revisions stay outside project
profiles.

The adapter records the complete resolved blueprint as a non-secret Copier
answer. When the blueprint contains one `terraform-root` component, the
template compiles its application capability selections into the static root
defined by [Personal Engineering Platform ADR 044](/projects/personal-engineering-platform/adrs/044-compiled-terraform-provider-roots).

A structure-only `python-pipeline` component receives the repository's
research ML scaffold. It includes a Python 3.12 uv project, Fire and Pydantic
contracts, Ruff, ty, pytest coverage, a local DVC graph, deterministic synthetic
data, rights and provenance records, and dataset-consumer registries. The
template does not write `uv.lock` or `dvc.lock`. Run the generated `lock` and
`repro` mise tasks so uv and DVC create their own lockfiles, then commit those
files with the project. `mise //packages/project-generator:template:research-ml`
renders a disposable project and verifies the complete generated task graph.

Component paths become Copier-owned paths. The layout contract decides
which component kinds also become mise configuration roots or pnpm workspace
packages. Its task ownership policy marks each standard task as generated,
inherited from the existing mise hierarchy, or delegated to a named mise
project. A profile-level task exception overrides that policy only for a genuine
project-specific deviation. A hosted project UI stays inside the existing UI
workspace and delegates its checks to `//ui`; it does not create a nested
workspace merely to express project ownership. Project and component catalog
records become typed structural edits with compare-before-replace values taken
from the checked-in contracts.

## Adopt existing platform components

Use `template_ownership: project` for existing components whose files the
project maintains. A profile can include several Terraform roots when all of
them use this policy. A generated Terraform root still requires a single
root in the profile.

When the current directory name differs from the stable component ID, set
`migration_name` to the existing directory name. For example, the platform
component `bootstrap-infrastructure` uses `bootstrap` to resolve to
`infra/bootstrap` during migration. The final layout resolves the same ID to
`terraform/roots/bootstrap-infrastructure`. The layout contract supplies the
parent directory in both cases.

To move one component while its kind still has a migration directory, set
`use_target_path: true` and remove `migration_name`. The component resolves
to its final directory while peers keep their current paths. Review the
Copier move before applying it. Migration-only kinds need a permanent kind
before they can use a target path.

Use `source_groups` for shared files that have no single movable root.
Each group has an `id`, a `name` and repository-relative `paths`. The catalog
and receipt record the group as a component. Its paths must match the source
inventory and cannot overlap another group or a component directory.
Copier does not gain permission to rewrite or move these paths.

For a project-owned uv member under `data-products/<namespace>/<product>`,
use `kind: python-data-product` with `product_key: [namespace, product]` and
`template_ownership: project`. Both key parts must be lowercase slugs. The
component ID stays independent of the path. The final layout preserves both
parts under `python/data-products/`.

## Move an adopted component

Run profile reconciliation after changing the layout for an existing component.
The receipt, catalog and managed source inventory must agree on the old root
and stable component identity. Keep the destination absent. Use a clean
checkout because ignored files below the old root stop planning.

Review each entry in `candidate.moves`. It lists files preserved byte for byte,
files managed by the previous template, and remaining literal path references
that need manual review. Check CI filters, deployment inputs and relative
imports as well. The scan cannot infer computed paths. Resolve local edits to
template files before moving the component.

The candidate updates the receipt, catalog, inventory, mise roots and pnpm
workspace registrations. Apply through `project:profile:reconcile:apply` with
the reviewed plan. Repeat reconciliation at the same instant and verify an
empty patch before starting another batch.

## Plan contract

```yaml
schema_version: 1
project_id: example
template_id: monorepo-project
template_revision: 0123456789abcdef0123456789abcdef01234567
answers:
  project_id: example
  monitoring_token_ref: doppler://example/monitoring-token
owned_paths:
  - packages/example
shared_manifest_edits:
  - kind: mise_config_root
    value: packages/example
  - kind: pnpm_workspace_package
    value: packages/example
  - kind: repository_project
    value:
      id: example
      kind: library
      catalog_record: system:example/library
  - kind: catalog_record
    value:
      id: system:example/library
      kind: system
      project: project:example
      source_paths: [packages/example]
```

The template revision must be a full Git commit. The engine normalizes Copier's
receipt to that full SHA in `.copier/projects/<project>.yml` and requires it for
later updates. Never edit that file by hand.

Shared manifests use typed additions and record replacements. A replacement
must include the expected old record, so the engine stops if another change has
already altered it. The template itself cannot write a shared manifest.
Plans that generate workspace package manifests declare a `pnpm_lockfile` edit.
The engine updates only the lockfile with lifecycle scripts disabled before it
runs template checks.

## Execution boundary

The engine copies the current checkout, including staged, unstaged, and
untracked files, into a detached temporary worktree. It commits that snapshot,
runs Copier without template tasks or trust, applies the declared structural
edits, rejects conflict markers and `.rej` files, and runs the checks from the
trusted template registry. Checks must not modify the candidate patch.

Only the project answers file, declared owned paths, and shared manifests named
by typed edits may change. Before applying the patch, the engine verifies that
the caller checkout has not changed since planning began. Unrelated working
copy edits remain untouched.

Answer keys that look like passwords, tokens, credentials, private keys, API
keys, or secrets are rejected unless the key ends in `_ref` or `_reference`.
The reference is safe to record; the secret value is not.

## Signed GHCR component archives

Opt in at the top level of a profile with one generated Terraform root.
The archive contains every tracked file under the selected component at the
dispatched main commit. Review that directory before enabling publication.

```yaml
artifacts:
  registry: ghcr
  component: api
  visibility: private
  signing: true
  attestations: true
```

1. Generate the project and apply its Terraform root with GitHub environment
   administration access. This creates `pep-artifacts-<project-id>` for
   `main`. Configure its `COSIGN_PRIVATE_KEY` and `COSIGN_PASSWORD` secrets
   outside Terraform. Distribute the trusted public key independently.
2. On a trusted machine, inject an owner classic PAT with package read/write
   as `GH_TOKEN`. Run `PROJECT_ID=example PACKAGE_VISIBILITY=private mise //:project:artifacts:bootstrap`
   with the actual project ID. This publishes only a synthetic bootstrap marker.
   The public repo's Actions token created a public marker in the
   [canary](https://github.com/Robbie-Palmer/hq/actions/runs/52982091639).
3. In [package settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility),
   keep independent permissions and grant `hq` Actions write access only if
   every workflow with package access may use the package. Check fork access.
   For explicitly public profiles, make the marker package public and rerun
   bootstrap with `PACKAGE_VISIBILITY=public`. This change is irreversible.
4. Dispatch the generated publish workflow on main. It checks API visibility
   and anonymous marker access before archiving and again before uploading.
   Preserve the bootstrap tag. Consume the resulting OCI digest and verify
   both Cosign bundles against the trusted key and the statement's archive hash.

The GitHub provider manages the environment. Package visibility and Actions
grants remain GitHub settings. Restrict package administrators because the
visibility checks and upload are separate requests.
