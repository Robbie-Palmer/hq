# Inbox Signal stores

This root owns the production and synthetic rehearsal pairs in the
`robbie-palmer/personal-site-inbox-signal` HCP Terraform workspace.
Execution stays local. Global remote state sharing and auto-apply stay off.
Never include these stores in the public-platform state.

Use a trusted workstation with Doppler access to `personal-site/dev_infra`
and the local public-platform account ID in `../public-platform/terraform.tfvars`.
The wrapper injects only Terraform, Cloudflare and Neon inputs. It resolves
the unique project names in the configured organization on each run.

```sh
mise //infra/inbox-signal:lint
mise //infra/inbox-signal:plan
```

The full plan must report four tracked resources with no changes. A missing
store or changed provider configuration needs investigation. Restore the
original resource where possible. Never recreate a populated archive to
clear drift.

For state recovery only, first verify that no other state owns the resources.
Confirm both project and bucket identities and review the import-only plan.
Run `mise //infra/inbox-signal:adopt` and repeat the full plan. The guard
rejects changes to live resources, extra addresses or mismatched identities.
Delete an unused saved plan under `.terraform`. Keep plans and state private.

The [lifecycle runbook](../../docs/runbooks/inbox-signal-lifecycle.md)
covers R2 policy verification, Neon audit checks, synthetic rehearsals and
the independent authorization required for a first private import.
