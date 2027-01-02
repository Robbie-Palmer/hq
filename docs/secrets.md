# Secrets and Configuration

This repo uses Doppler as the source of truth for both secrets and deploy-time
configuration. Non-secret values such as `RECIPE_API_URL`,
`PERSONAL_FINANCE_API_URL`,
`CF_PAGES_HOST`, and `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH` belong in Doppler too
when they are needed by CI/CD or runtime builds. Mark those values unmasked in
Doppler so the manual GitHub sync script publishes them as GitHub Actions
variables instead of encrypted secrets.

GitHub Actions secrets are write-only through GitHub's API. They can be listed,
but their values cannot be fetched back out with `gh`. Use the migration
workflow in `.github/workflows/migrate-github-env-to-doppler.yml` only with
short-lived Doppler read/write service tokens, then revoke those tokens.

## Doppler Project

The Doppler project is `personal-site`. It covers the monorepo's coupled site
and recipe runtimes because they ship as one deployed system.

Split into separate Doppler projects only when ownership, access control,
rotation cadence, or deployability diverge. Until then, separate configs inside
one project give enough structure without fragmenting the setup.

The stateful AI reviewer is the first deliberate exception. It is independently
deployable, has a GitHub App identity and inference budget unrelated to the
sites, and may eventually move to its own repository. Its secrets live in
Doppler project `ai-review`, not in `personal-site`.

The Work Graph is another deliberate exception. Its runtime, infrastructure,
and database-backup credentials live in Doppler project `work-graph`, keeping
its database and recovery access outside the personal-site credential boundary.

Virgin TV session recovery is a narrow personal-account exception. Its account
login lives in Doppler project `virgin-tv`, config `prd`, so the Mac mini can
use a read-only config token without gaining access to unrelated homelab
secrets. The recovered refresh token is installed directly into the home K3s
secret and is not copied back into Doppler. Its dedicated recovery-browser
profile is a separate local credential store: it contains session cookies,
uses mode `0700`, and must stay outside the repository and unencrypted backups.

Cloudflare token-management authority is the narrowest exception. Its one
operations config lives in Doppler project `cloudflare-token-bootstrap`, apart
from every deployment and infrastructure credential it can create or replace.
That config also holds the separate Worker-secret handoff token. The handoff
token cannot create API tokens and never enters a runtime or Terraform config.

## Config Layout

Configs are split by environment and runtime/control boundary:

| Config | Purpose | GitHub target |
| --- | --- | --- |
| `dev_pages_env` | Shared local Cloudflare Pages env vars | None |
| `dev_agent` | Preview-only credentials consumed by local agents and the remote operator workspace | None |
| `dev_agent_observability` | Query-only PostHog access for T3 Code on Vector | None |
| `dev_recipe_api` | Local recipe Worker/API/DB/OAuth config | None |
| `dev_infra` | Local Terraform/provider credentials | None |
| `dev_bootstrap_infra` | Local bootstrap Terraform credentials | None |
| `stg_pages_env` | Shared PR preview runtime env vars | `preview-site-ui`, `preview-recipe-api` |
| `stg_site_ui` | PR preview UI deploy credentials | `preview-site-ui` |
| `stg_recipe_api` | PR preview Worker/API automation config | `preview-recipe-api` |
| `ops_wedding_planner_prd` | Isolated Wedding Planner deployment and migration credentials | `production-wedding-planner` via a read-only config token |
| `ops_preview_agent_access` | Access credential rotation and preview Playwright QA | `preview-agent-access` |
| `cloudflare-token-bootstrap/ops_provisioner` | Separate account-token provisioning and Worker-secret handoff credentials | `production-cloudflare-token-bootstrap` |
| `prd_pages_env` | Shared production runtime env vars | `production-site-ui`, `production-recipe-api`, `production-recipe-ingest` |
| `prd_site_ui` | Production UI deploy credentials | `production-site-ui`, `production-recipe-api`, `production-recipe-ingest` |
| `prd_recipe_api` | Production Worker/API/DB/OAuth config | `production-recipe-api` |
| `prd_recipe_ingest` | Production recipe ingest Worker LLM config | `production-recipe-ingest` |
| `prd_infra` | Production Terraform/provider credentials | `production-infra` |
| `prd_bootstrap_infra` | Production bootstrap Terraform credentials | `production-infra-bootstrap` |
| `prd_bootstrap_plan` | Read-only bootstrap Terraform plan credentials | `production-infra-bootstrap-plan` |
| `prd_database_backup` | Encrypted Neon-to-R2 backup credentials and public encryption recipient | `production-database-backup` |
| `homelab/prd_remote_development_backup` | R2 credentials and restic password for the remote operator workspace | None |
| `virgin-tv/prd` | Virgin Media account login used only to recover the TV controller session | None |
| `prd_ci_repo` | Repo-wide sensitive CI like AI review and DVC | `production-ci` |
| `work-graph/prd_work_graph` | Work Graph runtime and deployment config | `production-work-graph` |
| `work-graph/analytics` | Work Graph private analytics operator credentials | `production-work-graph-analytics` |
| `work-graph/prd_work_graph_infra` | Work Graph Terraform/provider credentials | `production-work-graph-infra` |
| `work-graph/prd_work_graph_backup` | Work Graph encrypted Neon-to-R2 backup credentials | `production-work-graph-backup` |
| `ai-review/stg` | Isolated live-QA deployment of the stateful AI reviewer | None |
| `ai-review/prd` | Standalone stateful AI reviewer deploy and runtime config | `production-ai-review` |

Doppler config inheritance is not available on this workspace plan, so local
full-stack dev uses nested `doppler run` calls instead of duplicating values
into a composite config.

`dev_personal` is a locked legacy catch-all config kept only as a migration
reference. The repo should not depend on it.

Cloudflare automation uses account-owned API tokens so CI/CD is not coupled to
an individual Cloudflare user. Keep these boundaries separate:

| Token | Doppler configs | Scope |
| --- | --- | --- |
| `personal-site-terraform` | `dev_infra`, `prd_infra` | Terraform-managed Pages, R2, Hyperdrive, rulesets, DNS for `robbiepalmer.me`, and preview Access resources |
| `personal-site-production-deploy` | `prd_site_ui` | Production Pages/Workers deploys plus read-only R2, Hyperdrive, and Images access |
| `ai-review-staging-deploy` | `ai-review/stg` | Staging AI-review Worker deployment and read-only R2 access |
| `ai-review-production-deploy` | `ai-review/prd` | Production AI-review Worker deployment and read-only R2 access |
| `cloudflare-account-token-provisioner` | `cloudflare-token-bootstrap/ops_provisioner` | Account API Tokens Write for one account; creates downstream tokens but cannot deploy or change account settings |
| `cloudflare-worker-secret-handoff` | `cloudflare-token-bootstrap/ops_provisioner` | Workers Scripts Write for one account; writes only to Worker names in a reviewed bootstrap plan |

Never copy the Terraform token into UI, Worker, AI-review, preview, or legacy
configs. Roll each token independently, update its owning Doppler config, sync
the mapped GitHub environments, verify the new credential, and only then revoke
the previous secret.

## Pages Functions

Pages Functions use the Cloudflare Pages project environment. Pages Functions
need no separate OAuth secret today.

The source of truth for deployed Pages Functions config is the matching
`*_site_ui` Doppler config. Terraform reads related values from `dev_pages_env`
locally, but Terraform is not the owner of the values.

Current Pages Function config:

- `RECIPE_API_URL` - production Worker origin override
- `RECIPE_API_PREVIEW_ORIGIN_TEMPLATE` - maps PR aliases to preview Workers
- `PERSONAL_FINANCE_API_URL` - Personal Finance production Worker origin
- `PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE` - maps PR aliases to isolated Personal Finance Workers
- `CF_PAGES_HOST` - recognizes canonical PR aliases
- `POSTHOG_API_HOST` - optional PostHog ingest proxy override
- `POSTHOG_ASSETS_HOST` - optional PostHog assets proxy override

`MISE_GITHUB_TOKEN` is deployed as the encrypted Pages secret `GITHUB_TOKEN`;
never place it in the plain-text environment-variable map.

OAuth provider secrets and `BETTER_AUTH_SECRET` belong to the recipe Worker
configs, not the Pages UI/Functions configs.

PostHog browser analytics uses `NEXT_PUBLIC_POSTHOG_KEY` and
`NEXT_PUBLIC_POSTHOG_HOST` at build time. Those are not high-sensitivity
secrets, but they can still live in Doppler as unmasked config and sync to
GitHub variables through `scripts/sync-doppler-github-envs.sh`.

## Naming Rules

Prefer exact environment variable names consumed by code and tools.

Exception: GitHub Actions does not allow secret names beginning with
`GITHUB_`, so GitHub-targeted configs should use:

- `OAUTH_CLIENT_ID_GITHUB`
- `OAUTH_CLIENT_SECRET_GITHUB`

Workflows map those names to the Worker runtime names:

- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`

Google OAuth can use runtime names directly:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`

## Local Development

Start the full local stack with:

```bash
mise run //:dev
```

The root task injects both local runtime configs:

```bash
doppler run --project personal-site --config dev_pages_env -- \
  doppler run --project personal-site --config dev_recipe_api -- ...
```

`workers/recipe-api/scripts/dev.sh` maps `DATABASE_URL` to
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` so Wrangler can
emulate Hyperdrive without a `.dev.vars` file.

Required local Worker values in `dev_recipe_api`:

- `DATABASE_URL`
- `BETTER_AUTH_SECRET`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`

## Terraform

Run Terraform through mise:

```bash
mise run //infra/public-platform:plan
mise run //infra/public-platform:apply
mise run //infra/cloudflare-access:plan
mise run //infra/cloudflare-access:apply
mise run //infra/bootstrap:plan
mise run //infra/bootstrap:apply
```

Normal infra tasks inject both `dev_pages_env` and `dev_infra` locally.
Bootstrap infra tasks inject `dev_bootstrap_infra`. The wrappers map readable
Doppler names to Terraform's expected names, including
`TF_TOKEN_app_terraform_io` and `TF_VAR_*`.

`dev_pages_env` owns Pages runtime values that Terraform applies to Cloudflare
Pages:

- `RECIPE_API_URL`
- `RECIPE_API_PREVIEW_ORIGIN_TEMPLATE`
- `PERSONAL_FINANCE_API_URL`
- `PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE`
- `CF_PAGES_HOST`
- `POSTHOG_KEY` / `NEXT_PUBLIC_POSTHOG_KEY`
- `POSTHOG_HOST` / `NEXT_PUBLIC_POSTHOG_HOST`
- `CF_IMAGES_ACCOUNT_HASH` / `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH`

`dev_infra` owns normal provider credentials. Terraform should not receive UI
deploy credentials or privileged GCP credentials:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_SLACK_WEBHOOK_URL`
- `GITHUB_TOKEN` or `MISE_GITHUB_TOKEN`
- `TF_API_TOKEN`
- `NEON_API_KEY`
- `NEON_ORG_ID`
- `POSTHOG_API_KEY`
- `POSTHOG_PROJECT_ID` (unmasked; syncs to a GitHub Actions variable)

`dev_bootstrap_infra` owns foundational IAM and identity bootstrap credentials:

- `GCP_PROJECT_ID` (unmasked)
- `GCP_WORKLOAD_IDENTITY_PROVIDER` (unmasked)
- `GCP_TERRAFORM_SERVICE_ACCOUNT` (unmasked)
- `TF_API_TOKEN`

## GitHub environments

The account-foundation registry owns these environment names and protection
rules. Doppler is the source of deployment credentials for these workflows.

| GitHub environment | Doppler configs | Used by |
| --- | --- | --- |
| `preview-recipe-api` | `stg_recipe_api`, `stg_pages_env` | PR preview Worker/database jobs and preview cleanup |
| `preview-site-ui` | `stg_site_ui`, `stg_pages_env` | PR preview Pages build/deploy and preview comment |
| `preview-agent-access` | `ops_preview_agent_access` | Coding-agent credential rotation and one-run preview Playwright credentials |
| `production-wedding-planner` | `ops_wedding_planner_prd` | Wedding Planner Worker deployment and migration via [direct Doppler access](../workers/wedding-planner-api/README.md#production-release) |
| `production-recipe-api` | `prd_recipe_api`, `prd_site_ui`, `prd_pages_env` | Production recipe API deploy |
| `production-recipe-ingest` | `prd_recipe_ingest`, `prd_site_ui`, `prd_pages_env` | Production recipe ingest Worker deploy |
| `production-site-ui` | `prd_site_ui`, `prd_pages_env` | Production UI CI/CD and Cloudflare Images health check |
| `production-infra` | `prd_infra` | Terraform CI/CD |
| `production-infra-bootstrap` | `prd_bootstrap_infra` | Manual bootstrap Terraform |
| `production-infra-bootstrap-plan` | `prd_bootstrap_plan` | Read-only bootstrap Terraform PR plans |
| `production-remote-development-infra` | `homelab/prd_remote_development_infra` | Manual remote-development Terraform apply |
| `production-remote-development-infra-plan` | `homelab/prd_remote_development_infra` | Remote-development Terraform PR plans |
| `production-database-backup` | `prd_database_backup` | Scheduled encrypted Neon backup |
| `production-work-graph` | `work-graph/prd_work_graph` | Work Graph API deployment and migration |
| `production-work-graph-analytics` | `work-graph/analytics` | Scheduled private analytics publication |
| `production-work-graph-infra` | `work-graph/prd_work_graph_infra` | Work Graph Terraform CI/CD |
| `production-work-graph-backup` | `work-graph/prd_work_graph_backup` | Scheduled encrypted Work Graph Neon backup |
| `production-ci` | `prd_ci_repo` | AI review and ML pipeline CI |
| `production-ai-review` | `ai-review/prd` | Stateful AI reviewer Worker deployment |

`production-infra-bootstrap-plan` must require environment approval before its
Terraform Cloud token is released. The Google identity is read-only, but the
token still permits the local Terraform process to read the bootstrap state.

The remote-development plan workflow runs automatically for same-repository
pull requests and skips forks before loading environment credentials. Require
approval on the apply environment. The source config must keep `HCLOUD_TOKEN`
and `TF_API_TOKEN` masked. Mark `SSH_PUBLIC_KEY`,
`BOOTSTRAP_SSH_CIDRS`, and `BOOTSTRAP_MODE_ENABLED` unmasked so the sync
publishes them as GitHub environment variables.

For `production-wedding-planner`, set only `DOPPLER_TOKEN` in the GitHub
environment. Scope the read-only token to
`personal-site/ops_wedding_planner_prd`. The workflow reads the config at
deploy time. Keep its values in Doppler and skip the sync script.

For environments mapped by `scripts/sync-doppler-github-envs.sh`, run the
script after changing values in Doppler. It publishes unmasked values as
GitHub environment variables and masked or restricted values as secrets.
Pass one or more environment names to limit the sync, or omit them to sync
every mapped environment.

Restrict `preview-agent-access` deployments to the default branch. Its source
config, `ops_preview_agent_access`, should contain:

- `CLOUDFLARE_ACCOUNT_ID` (unmasked)
- `CLOUDFLARE_API_TOKEN` with only Access Service Tokens Read/Edit
- `DOPPLER_AGENT_CONFIG=dev_agent` (unmasked)
- `DOPPLER_PROJECT=personal-site` (unmasked)
- `DOPPLER_SERVICE_TOKEN` with read/write access only to `dev_agent`

`dev_agent` contains only `CF_ACCESS_CLIENT_ID`,
`CF_ACCESS_CLIENT_SECRET`, and `CLOUDFLARE_PAGES_HOST`. Local T3 Code agents load
this config only for the documented preview command. The remote operator
workspace injects it through its own read-only Doppler token and managed
Kubernetes Secret; the pilot workspace does not receive it. Agents must not
receive `dev_infra` or deployment credentials.

`dev_agent_observability` contains only `POSTHOG_PERSONAL_API_KEY`,
`POSTHOG_PROJECT_ID`, and `POSTHOG_QUERY_HOST`. Use a project secret API key
only after PostHog supports `query:read` and `tracing:read` for that key type.
Until then, use a dedicated personal API key restricted to this project and
those two read scopes. Do not copy the administrative `POSTHOG_API_KEY` from
`dev_infra` into this config. Set `POSTHOG_QUERY_HOST` to the private API
origin, `https://eu.posthog.com` for the current project, not the
`eu.i.posthog.com` ingestion origin.

## Preview Values

`stg_recipe_api` should own:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `NEON_API_KEY`
- `PREVIEW_AUTH_SEED`
- `CLOUDFLARE_PAGES_HOST`
- `CF_ACCESS_TEAM_DOMAIN`
- `CF_ACCESS_AUD`
- `NEON_PROJECT_ID`

`stg_pages_env` should own shared preview runtime config:

- `CF_IMAGES_ACCOUNT_HASH`
- `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH`
- `CLOUDFLARE_PAGES_HOST`
- `CF_PAGES_HOST`
- `RECIPE_API_URL`
- `RECIPE_API_PREVIEW_ORIGIN_TEMPLATE`
- `PERSONAL_FINANCE_API_URL`
- `PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE`
- `POSTHOG_KEY` / `NEXT_PUBLIC_POSTHOG_KEY` if preview analytics are enabled
- `POSTHOG_HOST` / `NEXT_PUBLIC_POSTHOG_HOST` if preview analytics are enabled

`stg_site_ui` should own preview UI deploy credentials:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

The preview workflow derives per-PR `BETTER_AUTH_SECRET`,
`PREVIEW_AUTH_PASSWORD`, and `DATABASE_URL`, then uploads those to the isolated
preview Workers with `--secrets-file`. `stg_recipe_api` also supplies a
spend-limited `OPENROUTER_API_KEY` so recipe imports can be QA'd end to end.

## Production Values

`prd_recipe_api` should own:

- `BETTER_AUTH_SECRET`
- `NEON_DATABASE_URL`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `OAUTH_CLIENT_ID_GITHUB`
- `OAUTH_CLIENT_SECRET_GITHUB`

`prd_recipe_ingest` should own:

- `OPENROUTER_API_KEY`

`prd_pages_env` should own shared production runtime config:

- `CF_IMAGES_ACCOUNT_HASH`
- `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH`
- `POSTHOG_KEY`
- `NEXT_PUBLIC_POSTHOG_KEY`
- `POSTHOG_HOST`
- `NEXT_PUBLIC_POSTHOG_HOST`
- `RECIPE_API_URL`
- `RECIPE_API_PREVIEW_ORIGIN_TEMPLATE`
- `PERSONAL_FINANCE_API_URL`
- `PERSONAL_FINANCE_API_PREVIEW_ORIGIN_TEMPLATE`
- `CF_PAGES_HOST`

`prd_site_ui` should own production UI deploy credentials:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

The sync script includes `prd_site_ui` and `prd_pages_env` when publishing the
production recipe environments. Worker deploy jobs therefore reuse the shared
Cloudflare deploy token and PostHog runtime settings without duplicating them
into each service-specific Doppler config.

`prd_infra` should own:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_SLACK_WEBHOOK_URL`
- `CF_IMAGES_ACCOUNT_HASH`
- `POSTHOG_KEY`
- `MISE_GITHUB_TOKEN`
- `NEON_API_KEY`
- `NEON_ORG_ID`
- `POSTHOG_API_KEY`
- `POSTHOG_PROJECT_ID` (unmasked; syncs to a GitHub Actions variable)
- `TF_API_TOKEN`

Rotate `CLOUDFLARE_SLACK_WEBHOOK_URL` by creating a replacement webhook URL in
the Slack app, setting the new value in both `dev_infra` and `prd_infra`,
running `scripts/sync-doppler-github-envs.sh production-infra`, then running
`mise run //infra/public-platform:plan` and applying the destination update. Verify the new
URL by sending a test through Cloudflare Notifications → Destinations →
Webhooks before deleting the old webhook from the Slack app.

`prd_bootstrap_infra` should own:

- `GCP_PROJECT_ID` (unmasked)
- `GCP_WORKLOAD_IDENTITY_PROVIDER` (unmasked)
- `GCP_TERRAFORM_SERVICE_ACCOUNT` (unmasked)
- `TF_API_TOKEN`

`prd_bootstrap_plan` should own:

- `GCP_PROJECT_ID` (unmasked)
- `GCP_WORKLOAD_IDENTITY_PROVIDER` (unmasked; PR-only provider)
- `GCP_TERRAFORM_SERVICE_ACCOUNT` (unmasked; read-only plan identity)
- `TF_API_TOKEN`

`prd_database_backup` should own:

- `AGE_RECIPIENT` (unmasked; public age recipient, never the private identity)
- `CLOUDFLARE_ACCOUNT_ID` (unmasked)
- `NEON_DATABASE_URL_UNPOOLED`
- `R2_DATABASE_BACKUPS_BUCKET_NAME` (unmasked)

The Neon URL should use a dedicated read-only backup role, the direct unpooled
endpoint, and either `sslmode=verify-full` or
`sslmode=require&channel_binding=require`. The Cloudflare token bootstrap owns
`CLOUDFLARE_R2_DATABASE_BACKUP_CREDENTIALS` and delivers it to the GitHub
environment as `CLOUDFLARE_R2_CREDENTIALS`. The private age identity must not
be stored in Doppler or GitHub; keep it in a password manager plus a separate
recovery copy.

`work-graph/prd_work_graph_backup` should own those same four names, but with a
direct URL for the dedicated `work_graph_backup` role and
`R2_DATABASE_BACKUPS_BUCKET_NAME` set to `work-graph-database-backups`. The
Cloudflare token bootstrap owns `CLOUDFLARE_R2_WORK_GRAPH_BACKUP_CREDENTIALS`
and delivers it as `CLOUDFLARE_R2_CREDENTIALS` to
`production-work-graph-backup`. The age recipient may be the same only if its
recovery-key custody is intentionally shared; the private identity still stays
outside Doppler and GitHub.

`work-graph/analytics` should own:

- `CLOUDFLARE_ACCOUNT_ID` (unmasked)
- `R2_REGION` (unmasked; `auto` for Cloudflare R2)
- `WORK_GRAPH_ANALYTICS_SCHEDULE_ENABLED` (unmasked)

The Cloudflare token bootstrap owns `CLOUDFLARE_R2_AUDIT_API_TOKEN`,
`CLOUDFLARE_R2_RAW_CREDENTIALS`, and `CLOUDFLARE_R2_MODEL_CREDENTIALS`. The
analytics environment consumes them with account R2 configuration read, raw
Object Read, and model Object Read and Write respectively. Keep report-reader
credentials in a separate execution boundary.

`prd_ci_repo` should own:

- `OPENROUTER_API_KEY`
- `SONAR_TOKEN`

This OpenRouter key is for repo-wide CI, such as AI review and ML pipeline
jobs. Recipe ingestion uses the separate key in `prd_recipe_ingest` so its
budget and limits can be managed independently.

The standalone Doppler project `ai-review`, config `prd`, should own:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID` (unmasked)
- `AI_REVIEW_APP_ID` (unmasked)
- `AI_REVIEW_APP_INSTALLATION_ID` (unmasked)
- `AI_REVIEW_APP_PRIVATE_KEY`
- `AI_REVIEW_WEBHOOK_SECRET`
- `OPENROUTER_API_KEY`
- `OPENCODE_API_KEY` (optional while anonymous free-model access is available)

The GitHub App is installed only on `Robbie-Palmer/hq`. Its App ID
and installation ID are identifiers, while its private key and webhook secret
must remain masked. The OpenRouter key is a separate, spend-limited runtime
credential used by the current scouts and merger. OpenRouter is the default
paid gateway because its broad model/provider catalogue and routing/failover
features fit the reviewer. Workers AI is not a runtime dependency: its
provider-specific integration and higher price for the current anchor model do
not improve this review pipeline.

## QA Commands

These commands validate the wiring without printing secret values:

```bash
doppler secrets --project personal-site --config dev_pages_env --only-names
doppler secrets --project personal-site --config dev_recipe_api --only-names
doppler secrets --project personal-site --config dev_infra --only-names
doppler secrets --project personal-site --config dev_bootstrap_infra --only-names
doppler secrets --project personal-site --config prd_bootstrap_plan --only-names
doppler secrets --project personal-site --config prd_database_backup --only-names
doppler secrets --project work-graph --config prd_work_graph_backup --only-names
doppler secrets --project ai-review --config prd --only-names
doppler secrets --project homelab --config prd_remote_development_infra --only-names
doppler secrets --project virgin-tv --config prd --only-names
scripts/sync-doppler-github-envs.sh production-infra-bootstrap-plan
scripts/sync-doppler-github-envs.sh production-cloudflare-access-plan
scripts/sync-doppler-github-envs.sh production-cloudflare-access-drift
scripts/sync-doppler-github-envs.sh production-cloudflare-access
scripts/sync-doppler-github-envs.sh production-remote-development-infra-plan
scripts/sync-doppler-github-envs.sh production-remote-development-infra
scripts/sync-doppler-github-envs.sh production-database-backup
scripts/sync-doppler-github-envs.sh production-work-graph-backup
scripts/sync-doppler-github-envs.sh production-ai-review

mise run //:dev
mise run //infra/public-platform:format:check
mise run //infra/public-platform:precommit-lint
mise run //infra/cloudflare-access:precommit-lint
mise run //infra/bootstrap:format:check
mise run //infra/bootstrap:precommit-lint
CI=true mise run //workers/recipe-api:typecheck
doppler run --project personal-site --config dev_recipe_api -- mise x -- pnpm --dir workers/recipe-api exec wrangler deploy --dry-run
```
