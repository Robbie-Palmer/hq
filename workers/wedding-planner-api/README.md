# Wedding Planner API

The private planner stores a versioned plan for an owner and an optional partner. The Pages
function forwards requests on the site's own origin to the Wedding Planner
Worker. PostgreSQL stores published playlists separately from private plans.
Guest links never grant access to a plan.

## API contract

The [OpenAPI document](openapi.json) covers plans and playlists under
`/api/wedding-plans/v1`.
The browser and Worker share validation from `wedding-planner-contracts`.
The Worker checks each session and resolves the plan owner on every request.
The owner and their configured partner have equal editing rights. Guest field access belongs to the separate
authorization service.

- GET returns the current plan, ID, revision and timestamp. A signed-in owner
  without a plan receives `404 plan_missing` and their account email.
- POST accepts a plan and the `expectedEmail` from the missing-plan response.
  A change of account invalidates that request. A second creation returns 409.
- PUT accepts a plan, its ID and `expectedRevision`. PostgreSQL checks the
  owner, ID and revision in one update. A stale write returns 409. Export the
  pending draft and reload before reconciling changes.
- Writes require the site's origin. Requests are limited to 4 MiB. Never log
  request bodies, session cookies, authorization codes or database exceptions.

### Sharing one plan

The optional `WEDDING_SHARED_PLAN` setting pairs two approved Google accounts.
Set it in the isolated production config using this format.

```json
{"owner":"river@example.test","partner":"ash@example.test"}
```

The owner must sign in once so PostgreSQL has their verified account ID.
Until then the partner receives `403 access_denied` with `X-Wedding-Plan-Access: owner-pending` and can retry or sign out.
After that either person can create the first plan. Both use the owner's
existing plan and playlist permissions. Each keeps their own session.
The Worker marks shared responses with `X-Wedding-Plan-Access: shared`.
Additional approved accounts stay separate. Pairing does not merge, copy
or delete any existing plans.

To revoke a partner, remove the pairing and their approved email, then
redeploy. Keeping both emails approved without the pairing restores separate
access. The original owner retains the wedding. Never put real addresses
in the disposable browser fixture.

### Music sharing

Either editor can create a publication at `POST /playlists`. Keep the
returned tokens in the private plan and protect exported backups. Reading or
updating `/playlists/{id}` requires both an editor's session and the moderation
bearer token. An update must supply the current publication revision. Guest
activity leaves that revision unchanged. Publishing preserves new requests,
contributors and votes, including votes on tracks the owner merged.

Guests use the invite bearer token and a browser-generated UUID in
`x-wedding-guest-id` at `/guest-playlists/{id}`. They can post to
`/suggestions` and `/votes`. Public responses omit private moments, hidden
songs, rejected songs, voter IDs and contributor IDs.

## Before enabling a site

1. Provision a dedicated PostgreSQL database. Use an isolated database and
   a distinct session secret for each preview. Back up the target and apply
   committed migrations with `mise //packages/wedding-planner-data:db:migrate`
   using the target's scoped `DATABASE_URL`. Bind the Worker to that database
   with `HYPERDRIVE`. Local environments can use `DATABASE_URL` directly.
2. Set `BETTER_AUTH_URL` to the HTTPS Pages or site origin and provision
   `BETTER_AUTH_SECRET` outside the repository. Production uses
   `DEPLOYMENT_ENV=production`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and
   `WEDDING_ALLOWED_EMAILS`, a JSON array of verified Google email addresses.
   Register `/api/wedding-plans/auth/callback/google` on the site origin.
   Accounts have independent plans unless paired using `WEDDING_SHARED_PLAN`.
3. Protect the Worker origin with Cloudflare Access. Configure Pages with
   `DEPLOYMENT_ENV`, the dedicated Access service token bindings
   `WEDDING_ACCESS_CLIENT_ID` and `WEDDING_ACCESS_CLIENT_SECRET`, and the HTTPS Worker
   origin in `WEDDING_PLANNER_API_URL`.
4. For preview, set `DEPLOYMENT_ENV=preview` and `CF_PAGES_HOST` on both
   services. Use `WEDDING_PLANNER_API_PREVIEW_ORIGIN_TEMPLATE` with a `{pr}`
   placeholder on Pages. The Worker accepts synthetic email/password sessions
   only at a canonical HTTPS PR origin. Use fictional data. The preview API
   tests create their own sessions. The UI sign-in button targets Google.
5. Confirm unauthenticated requests are denied, two owners remain isolated,
   stale updates fail and sign-out revokes the cookie. Create a disposable plan and
   check that a new tab opens it automatically after sign-in.

### Pages configuration

The public-platform Terraform project accepts the JSON secrets
`WEDDING_PLANNER_PRODUCTION_PROXY` and `WEDDING_PLANNER_PREVIEW_PROXY`.
Each object needs `origin`, `client_id` and `client_secret`. Use a bare HTTPS
origin and include `{pr}` in the preview hostname. Use different Access
service tokens for each environment and for Finance. Configure only the
environments that are ready. Missing settings disable server requests.
Private workflows stay locked when the API is unavailable.

## Production release

Account Foundation manages the `personal-site/ops_wedding_planner_prd`
Doppler config and the reviewed, main-only `production-wedding-planner`
GitHub environment. The dedicated config lives under Operations because the
workspace and the site's Production environment are both at capacity.
Keep inheritance disabled. Put a read-only service token scoped to this config
in the environment's `DOPPLER_TOKEN` secret. Populate the config with these values.

- `CLOUDFLARE_ACCOUNT_ID` and a Worker deployment `CLOUDFLARE_API_TOKEN`
- `DATABASE_URL` for migrations and `WEDDING_HYPERDRIVE_ID` for the same database
- `BETTER_AUTH_SECRET` with at least 32 random bytes
- `WEDDING_ALLOWED_EMAILS` as a nonempty JSON array of approved addresses
- Optional `WEDDING_SHARED_PLAN` as described in [Sharing one plan](#sharing-one-plan)
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for a web application with
  `https://robbiepalmer.me/api/wedding-plans/auth/callback/google` registered

Run `mise //workers/wedding-planner-api:deploy:preflight` from a trusted
operator session. It checks the dedicated config without publishing a Worker
or connecting to the database. It reports missing names without values.

The `wedding-planner` Neon project uses PostgreSQL 17 on its `main` branch
in `aws-us-east-1`. Keep the project ID in `WEDDING_NEON_PROJECT_ID`.
Use the direct endpoint for both the migration URL and the `wedding-planner-db`
Hyperdrive origin. Both use the `wedding_planner` database and `wedding_owner`
role. Disable Hyperdrive caching and limit origin connections to five.
Keep the password outside Terraform. The R2 playlist buckets are unbound.
A fresh database needs only the committed schema migrations.

The [Worker token plan](worker-token.yaml) grants Workers Scripts Write to
the account-owned `hq-wedding-planner-deploy` token. Follow the
[bootstrap runbook](../../docs/runbooks/project-secret-bootstrap.md#cloudflare-token-checks)
using a short-lived `WEDDING_DOPPLER_WRITER` scoped to the dedicated config.
Revoke that writer after the handoff. The Worker deployment reads the new
value from Doppler.

Apply [Cloudflare Access](../../infra/cloudflare-access/README.md) before
publishing the Worker. Keep the `wedding-planner-production-pages` service
token in `personal-site/prd_infra` as part of `WEDDING_PLANNER_PRODUCTION_PROXY`.
Use `https://wedding-planner-api.robbiepalmer95.workers.dev` as its origin.
Sync that secret to `production-infra`, apply the public platform configuration
and deploy Pages. Renew the service token before its one-year expiry.
If its resource UUID changes, update the Access policy too.

Set the repository variable `WEDDING_PLANNER_PRODUCTION_READY=true` after
those steps. Run **Wedding Planner production** on main and review the
environment approval. The job checks the bundle, applies migrations, publishes
the Worker and verifies the serving version. It checks direct Worker denial,
anonymous plan denial and Google sign-in initiation through Pages. Complete a
sign-in with an approved account to verify the provider callback. Confirm
that another account cannot access that plan.

## Checks and rollback

Run the following from the repository root with Docker available.

```sh
mise //:wedding:check
mise //workers/wedding-planner-api:openapi:breaking -- HEAD
NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder mise //ui:test:e2e:wedding:database
```

The integration task migrates a disposable PostgreSQL instance and exercises
the Worker in workerd. After changing the contract, regenerate it with
`mise //workers/wedding-planner-api:openapi:generate`. The first contract
establishes the baseline for future breaking-change checks.

To suspend access, remove the Pages origin binding and restore the last
compatible Worker. Preserve the database for recovery. The editor has no
local fallback. To restore a backup, sign in and import the file in Exports
after checking which plan it will replace.
