# hq

[![Codecov coverage](https://codecov.io/github/Robbie-Palmer/hq/branch/main/graph/badge.svg)](https://app.codecov.io/github/Robbie-Palmer/hq)
[![Lines of Code](https://sonarcloud.io/api/project_badges/measure?project=Robbie-Palmer_personal-site&metric=ncloc)](https://sonarcloud.io/summary/new_code?id=Robbie-Palmer_personal-site)
[![Duplicated Lines (%)](https://sonarcloud.io/api/project_badges/measure?project=Robbie-Palmer_personal-site&metric=duplicated_lines_density)](https://sonarcloud.io/summary/new_code?id=Robbie-Palmer_personal-site)
[![Reliability Rating](https://sonarcloud.io/api/project_badges/measure?project=Robbie-Palmer_personal-site&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=Robbie-Palmer_personal-site)
[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=Robbie-Palmer_personal-site&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=Robbie-Palmer_personal-site)
[![Maintainability Rating](https://sonarcloud.io/api/project_badges/measure?project=Robbie-Palmer_personal-site&metric=sqale_rating)](https://sonarcloud.io/summary/new_code?id=Robbie-Palmer_personal-site)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Robbie-Palmer/hq/badge)](https://scorecard.dev/viewer/?uri=github.com/Robbie-Palmer/hq)

My monorepo for [robbiepalmer.me](https://robbiepalmer.me), software projects, experiments,
writing, infrastructure, and homelab configuration.

Things you can visit:

- [Recipe Site](https://robbiepalmer.me/recipes), with its [project notes](https://robbiepalmer.me/projects/recipe-site)
- [Asset Tracker](https://thelongsum.com/assettracker), with its [project notes](https://robbiepalmer.me/projects/personal-finance-app)
- [Agentic Code Review](https://robbiepalmer.me/projects/agentic-code-review) and its [GitHub App](https://github.com/apps/robbie-palmer-ai-review)
- [Work Graph](https://robbiepalmer.me/projects/work-graph) and its [Access-protected API](https://work-graph.robbiepalmer.me)
- [Autonomic Satellite Swarm](https://robbiepalmer.me/satellite-swarm), an interactive simulation with [project notes](https://robbiepalmer.me/projects/autonomic-satellite-swarm)

Each project owns its details in its own README:

- [`ui/`](ui/), the website itself (Next.js static export on Cloudflare Pages).
  Content authoring guides: [blog](ui/content/blog/README.md),
  [projects](ui/content/projects/README.md)
- [`functions/`](functions/README.md), Pages Functions running alongside the static site
- [`workers/recipe-api/`](workers/recipe-api/README.md), API and auth Worker behind the recipe features
- [`workers/recipe-ingest/`](workers/recipe-ingest/README.md), durable photo-to-recipe ingestion pipeline
- [`packages/`](packages/), shared libraries (database schema, domain model, parsing, observability)
- [`ml-pipelines/`](ml-pipelines/README.md), DVC-managed ML experiments feeding the recipe features
- [`data-pipelines/`](data-pipelines/README.md), operational ELT pipelines and analytical marts
- [`cpp/`](cpp/README.md), C++ projects with shared formatting and static-analysis tooling
- [`ai-review/`](ai-review/README.md), stateful AI code-review service
- [`homelab/`](homelab/README.md), home lab declared as code
- [`infra/`](infra/README.md), independently stateful Terraform roots for bootstrap, the public platform, and remote development
  for Cloudflare, Neon, and PostHog
- [`backups/`](backups/README.md), encrypted Postgres backups to R2
- [`docs/`](docs/), project context and guides: [external dashboards](docs/dashboards.md),
  [social preview QA](docs/social-previews.md), [database operations](docs/database.md),
  [preview environments](docs/preview-environments.md), [local CodeQL](docs/local-codeql.md),
  [secrets](docs/secrets.md), and
  focused [operational runbooks](docs/runbooks/)

## Development

All build and development tasks run through [mise](https://mise.jdx.dev/). Task definitions live in
`.mise.toml` (repo-wide) and each project's own `mise.toml`; browse everything with `mise task --all`.

```bash
mise //:install   # install dependencies
mise //ui:dev     # site only, http://localhost:3000
mise //ui:finance:dev  # The Long Sum, http://localhost:3000/assettracker
mise run //:dev   # site + recipe-api Worker together (requires Doppler)
```

The two sites share the `ui` workspace. Run `mise //ui:build` for the personal
site or `mise //ui:finance:build` for [The Long Sum](ui/personal-finance-app/README.md).

Both apps import React controls, theme defaults, Tailwind styles and the
`cn` helper from [`@hq/ui`](packages/ui/package.json). Each app declares
its own Tailwind sources and owns its Next.js layout and routing. Keep
site-specific widgets in `ui/components` and finance features in
`ui/personal-finance-app`. Use `browser-base/storage` for browser storage.
Run `mise //packages/ui:check` and `mise //packages/browser-base:check`
to test the shared packages independently.

Pull requests collect SonarQube and Codecov reports for changed projects and
their workspace dependants. CI uses the coverage tasks in `.mise.toml` and
the shared inputs in `scripts/affected-projects.mjs`. Main, manual runs,
global tooling changes and unavailable Git comparisons retain full coverage.
Run `mise //:sonar:coverage` locally for the complete suite.

### Finance CI timings

The [Finance CI timings workflow](.github/workflows/ci-timings.yml) runs daily
and on demand, outside the PR checks. Open its job summary for the comparison
or download the JSON artifact for individual PRs. To query GitHub locally,
sign in with the GitHub CLI and run `mise //:ci:timings`.

The [baseline](scripts/ci-timings-baseline.json) covers 22–23 December 2026,
after the standalone deployment in #2315 and before the build split. Each
report checks the 50 most recently updated PRs merged into main. A sample
must touch the finance app and may also change finance packages. The app
directory moved from `ui/app/_projects/personal-finance-app` to
`ui/personal-finance-app`. Only complete, successful first runs on each
PR's final revision count. Reruns, mixed changes and truncated results
would make the comparison less reliable.

Elapsed time runs from the first PR workflow's creation to the last job's
completion, including queues. The report shows the median and nearest-rank
90th percentile. Combined job time adds up parallel work in UI CI, SonarQube,
pnpm compatibility and preview. It measures runner use in seconds before
billing adjustments. Small samples and cache conditions can affect both.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents should also read [AGENTS.md](AGENTS.md).
