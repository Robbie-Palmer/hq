# Personal Finance infrastructure

This Terraform root owns the generated stateful infrastructure for the
Personal Finance App: the API Worker and Hyperdrive binding, Cloudflare Access,
an R2 backup bucket, production and preview Neon projects, and PostHog
telemetry and alerts. Project-owned operation hooks live beside the generated
rollout manifest and are kept separate from the Copier-owned resource graph.

HCP Terraform stores state in `personal-site-personal-finance` and uses local
execution. Account foundation disables automatic apply, global state sharing,
and project-wide state sharing. No other workspace can read this state.

## Delivery boundaries

Account foundation creates two Doppler projects so every credential scope uses
an environment root config. The Developer plan permits four environments per
project and this workplace does not support config inheritance. The
`personal-finance` project owns plan, drift, apply, and backup credentials.
The `personal-finance-operations` project owns preview and alert credentials.

| Config | Use | Minimum access |
| --- | --- | --- |
| `personal-finance/ops` | Production plans | Read and lock this HCP workspace |
| `personal-finance-operations/preview` | Isolated previews | Preview-scoped Cloudflare and Neon writes |
| `personal-finance/drift` | Scheduled main-branch drift checks | Read and lock this HCP workspace |
| `personal-finance/apply` | Reviewed main-branch applies | Read and write this HCP workspace |
| `personal-finance/backup` | Database backup and restore | Direct database connection, R2 bucket settings, and public age recipient |
| `personal-finance-operations/alerts` | Alert evaluation and delivery | PostHog alert and project-owned delivery access |

The `ops`, `drift`, and `apply` configs provide `TF_API_TOKEN`. The wrapper
maps it to Terraform's `TF_TOKEN_app_terraform_io` variable at process runtime.
Doppler remains the source of secret values. Terraform configuration, state,
plan comments, and repository files must not contain the token.

The HCP organization uses the free Personal Developer plan. It does not offer
workspace-scoped team tokens, so the three configs may initially hold an
operator token. Separate Doppler root configs and GitHub environments prevent
pull-request and drift jobs from receiving the production config.
Replace the tokens with workspace-scoped team tokens if the HCP plan changes.

Account foundation also creates these GitHub environments:

| Environment | Branch policy | Review gate |
| --- | --- | --- |
| `production-personal-finance-plan` | Pull-request branches | Required |
| `preview-personal-finance` | Internal pull requests | None |
| `production-personal-finance-drift` | `main` only | None |
| `production-personal-finance` | `main` only | Required |
| `production-personal-finance-backup` | `main` only | None |
| `production-personal-finance-alerting` | `main` only | None |

After account foundation creates and protects them, populate the Doppler
configs and mirror each config to its matching GitHub environment:

```bash
mise run //infra/personal-finance:credentials:sync
```

The sync command creates one read-only, config-scoped Doppler service token per
config and installs only that token in its matching GitHub environment. It does
not copy provider values into GitHub. Do not run it before the environment
protection rules exist.

The committed handoff contract at
`operations/bootstrap-contract.json` lists required names, never values. Check
the contract before populating any config:

```bash
mise run //infra/personal-finance:bootstrap:check
```

After injecting one scoped config, run its presence check through that config's
service token. The check reads environment-variable presence and prints only
missing names:

```bash
OPERATIONS_SECRET_CONFIG_REF=doppler://personal-finance-operations/preview \
  doppler run --project personal-finance-operations --config preview -- \
  mise run //infra/personal-finance:bootstrap:check:runtime
```

The reviewed `r2-personal-finance-backup` bootstrap plan delivers the managed
R2 bundle to `production-personal-finance-backup` as `CLOUDFLARE_R2_CREDENTIALS`.
The backup config deliberately excludes the private age identity and scratch
restore target. Supply `AGE_IDENTITY_FILE`, `RESTORE_DATABASE_URL`, and
`RESTORE_OBJECT_KEY` only for an attended restore drill from the separate
recovery-key custody path. The scheduled workflow creates backups only; it
cannot run a restore because GitHub and Doppler do not hold the private key.

## Commands

Run operations through mise:

```bash
mise run //infra/personal-finance:format
mise run //infra/personal-finance:validate
mise run //infra/personal-finance:lint:tflint
mise run //infra/personal-finance:security:scan
mise run //infra/personal-finance:test
mise run //infra/personal-finance:plan
mise run //infra/personal-finance:plan:drift
mise run //infra/personal-finance:apply
mise run //infra/personal-finance:bootstrap:check
```

The pull-request workflow always runs static checks and the generated-resource
test. Remote plan, apply, and drift steps additionally require the repository
variable `PERSONAL_FINANCE_TERRAFORM_READY=true`. Keep it unset while Account
Foundation creates the protected environments and the scoped Doppler configs.
After the non-secret inputs and provider credentials are handed off, set the
variable and require a reviewed remote plan before merge.

The account-foundation apply must run before this root's first remote plan.
Review that first plan against the generated ownership manifest before applying
it. The next plan must report no changes; if it contains any resource action,
stop and inspect the state before continuing.

The [operations runbook](recovery.md) covers credentials, drift, destructive
plans, state recovery, and the handoff to runtime provisioning.

## Browser access

Pages authenticates the connection to the Finance Worker with a service token.
The production deploy copies only `allowed_emails` from
`PERSONAL_FINANCE_TERRAFORM_CLOUDFLARE_ACCESS` into the private
`FINANCE_ALLOWED_EMAILS` Worker binding. It requires a non-empty list.
Redeploy the Worker when changing the Access policy. Google sign-in requires a
verified email on that list. The Worker checks active sessions again on each
data request, so a removed address loses access after redeployment. Isolated
previews use their own password accounts.

Pages accepts up to 4 MiB per Finance request, or 20 MiB for balance and
capital flow histories. The Worker also enforces smaller route-specific limits.

## Optional investment data

Apply all committed migrations before deploying the API. Set `FUND_MARKET_USER_ID`
to the subscribing authentication user ID in the production deploy config.
Only that login may access the single subscriber cache. The route returns empty
results to other users, including other members of the same household.
Keep the binding and provider keys in the same production Doppler config.
The preview deploy omits them. For local development, put separate
test keys in the Worker’s ignored `.dev.vars` file.

| Worker secret | Provider | Minimum refresh interval |
| --- | --- | --- |
| `FUNDFACTS_API_KEY` | [FundFacts](https://fundfactsapi.com/docs) | Every eight days per ISIN, at most four attempts in a calendar month for one ISIN |
| `EODHD_API_TOKEN` | [EODHD](https://eodhd.com/financial-apis/api-for-historical-data-and-volumes) | Every 24 hours per share class, requesting the past 365 days |

Refresh limits apply per subscriber and ISIN. Before reusing a key with a
different `FUND_MARKET_USER_ID`, check the previous subscriber’s cooldown and
monthly usage. The new subscriber starts with separate reservations.

Use a free key with overages disabled. Check coverage of `GB00BD3RZ582.EUFUND` and the sterling trading line `VUAG.LSE`
on the chosen plan. Leave a provider unset if access requires a purchase.
EODHD authenticates in the query string. Keep outbound URLs out of telemetry.
The tables store dated observations separately from household facts. Failed
attempts use the same cooldown and preserve the previous observations.

The production Worker checks for updates daily at 06:17 UTC. Opening a linked
fund also checks for updates. Both paths use the same database reservations.
The daily trigger also purges expired demo households and their temporary
identities, even when market refresh is disabled. Access ends after 24 hours.
Database backups follow their existing retention schedule. Each source can
open up to 20 concurrent demos. Refreshing a valid demo reuses its household.
Preview deployments have no scheduled trigger.

### Planned browser workflows

The following Accounts views and the `finance:fund-catalogue` task ship in
the upcoming Asset Tracker interface change. This API release can run
independently. Wait for the interface change before trying these steps.

Accounts → Portfolio analysis → Fund history compares accumulating GBP prices
on common trading days. Check the [official Bank Rate history](https://www.bankofengland.co.uk/boeapps/database/Bank-Rate.asp)
and update `domain/bankRate.ts` when the rate changes. Per-user positions are
separate from account balances. An account may include other providers.

With a signed-in session, open Accounts → Portfolio analysis → Diversification.
The whole portfolio includes positive property equity after linked mortgages.
Switch to Financial assets to exclude property, or Cash only to see currencies.
Amounts use the selected base currency. A fund’s quoted currency provides no
information about the currencies of its constituents.

### Private fund catalogue

Download the [Vanguard UK self-managed charges report](https://www.vanguardinvestor.co.uk/content/dam/intl/uk-retail-direct/documents/vanguard-self-managed-service-costs-and-charges.pdf).
With Poppler's `pdftotext` installed, convert the local report using a new output path.

```sh
mise //ui:finance:fund-catalogue -- "$HOME/Downloads/charges.pdf" "$HOME/Downloads/funds.csv"
```

Check the count, dates and share classes against the report before using
**Import fund catalogue** and **Save catalogue**. The template also accepts
other providers. Keep all nine columns, including empty ones. Each row needs
an ISIN with a valid check digit and a search label. Dates use YYYY-MM-DD.
Enter ongoing charges as percentages such as 0.23%. The source page is a
local reference. Older dated metadata is skipped on refresh. A refresh
preserves allocations and private holdings. Keep issuer data out of Git.

Use **Investments only** to select an account. Choose an individual fund to
preview its holdings, then allocate the percentage held in each account.
The remaining balance stays unclassified unless another fund covers it.
Instrument allocations apply wherever that instrument appears. Taxable
comparisons linked to accounts take priority over manual percentages.
Private allocations affect diversification only.

Use **Import holdings (Vanguard XLSX or CSV)** for each share class of
interest. Choose the Vanguard Holdings details export or use the dated CSV
template with the same ISIN on every row. Check the reporting date and
coverage before saving. The browser reads the file locally and sends only
dated weights and labels to private storage. These take precedence over
the provider summary for that ISIN. Removing the private file restores
any available provider weights. Adding a fund never enables a new market
feed. The scheduled trigger never downloads files from Vanguard’s website.
The separate source weights CSV applies for the current tab only.

The partial pension transfer comparison deducts one-off costs from the amount
moved. The workplace fund stays invested while the transfer is in cash.
Enter the market move during that interval, then set annual growth before
fees for each fund. Annual charges apply to each year's closing value.
The comparison shows the SIPP growth needed to match the workplace fund
at the chosen horizon. Break-even time assumes smooth monthly compounding
of each fund's return after fees. New payroll contributions and retained
balances stay in the workplace scheme on both paths. The comparison
excludes scheme benefits. Trial inputs reset on reload.

For a mixed taxable account, save a linked comparison for each fund. Give
each a distinct ISIN, market value and acquisition cost, with consistent
investor assumptions. The values determine proportions of one account balance.
The forecast uses the account return and splits ordinary trades proportionally.
Extra sales to cover tax follow withdrawal order, then ISIN order.
