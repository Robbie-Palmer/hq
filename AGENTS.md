# Project Guide for Coding Agents

## Build System

This repo uses [mise](https://mise.jdx.dev/) with its experimental monorepo layout. Tasks live in
`.mise.toml` and per-project `mise.toml` files; discover them with `mise task --all`. Always run
tasks through mise (`mise //:task-name`, `mise //project:task-name`). Never run raw `pnpm run`/`npm run`.

If mise is unavailable in your environment, fall back to pnpm inside `ui/` (`pnpm install`,
`pnpm typecheck`, `pnpm lint`, `pnpm test`). The build requires `NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH`
to be set; any non-empty value works for verification builds:

```bash
NEXT_PUBLIC_CF_IMAGES_ACCOUNT_HASH=placeholder pnpm build
```

T3 Code reads the checked-in `t3.json`. Its synchronous new-worktree setup script trusts this
repository's `.mise.toml` before the agent starts, so mise tasks work in each generated worktree.

Keep declarative configuration declarative. When mise tasks, Nix or NixOS files, Kubernetes or K3s
manifests, GitHub Actions workflows, or similar configuration need a multi-line shell or other
procedural program, call a checked-in script owned by the relevant project. Do not embed long Bash,
Python, JavaScript, or similar program bodies in configuration files. Short single-command
invocations may remain inline.

After changing frontend code, run `mise //ui:lint`. The `@shadcn/lint` policy lives in
`ui/.oxlintrc.json`; keep recipe-specific color and class guidance scoped to the recipe overrides.

Drizzle migration names must state an action and a specific subject in lowercase snake_case. Generate
them through the owning mise task and pass the name as its first argument, for example
`mise //workers/recipe-api:db:generate -- add_recipe_notes`. The task rejects omitted, random, and
vague names. Do not invoke `drizzle-kit generate` directly.

## Python Conventions

Do not add module-level docstrings. Do not use `argparse` for Python CLIs; use Google Fire for
command dispatch and Pydantic models for validating command inputs.

Do not create generic `io.py` modules. Keep I/O helpers in a domain-specific module. If helpers are
genuinely reusable across domains, move them into an established shared package.

## Agent-Friendly Markdown

Every major page has a plain-Markdown twin at the same URL with a `.md` suffix (e.g.
`/projects.md`), indexed at `/llms.txt`. Prefer these when fetching page content.

Idea pages explain concepts independently of the projects or initiatives that use them.
Keep them domain-agnostic unless the concept itself belongs to a specific domain. Do not
add project or initiative links to idea-page prose; link from projects and initiatives to ideas.

## Work Graph

When asked to take or update Work Graph tickets, read
`.agents/skills/work-graph/SKILL.md`. Run `work-graph prime` for the current short workflow. The
CLI can infer lease fencing fields for ticket commands, so do not carry lease UUIDs through the
conversation unless a recovery or audit needs them.

## Agent Coordinator dependency delivery

Agents handling admitted dependency vulnerabilities for `Robbie-Palmer/hq` must follow
[`docs/runbooks/agent-coordinator-hq-delivery.md`](docs/runbooks/agent-coordinator-hq-delivery.md).
That contract covers pull-request authority, merge policy, and proof and rollback
for each affected production target. A merged pull request alone does not close an incident.

## Protected Preview QA

PR previews remain behind Cloudflare Access. The remote operator runtime receives the preview-only
`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` credentials from its secret store. For HTTP
inspection, use the allowlisted wrapper so the credentials can only be sent to a canonical
`pr-<number>` Pages hostname. If the variables are already present, run:

```bash
mise run //:preview:fetch -- https://pr-123.personal-site-bu5.pages.dev/projects.md
```

Local T3 Code worktrees do not inherit Doppler values. Inject only the dedicated preview-agent
config for this command:

```bash
doppler run --project personal-site --config dev_agent -- \
  mise run //:preview:fetch -- https://pr-123.personal-site-bu5.pages.dev/projects.md
```

This exact `doppler run` command is the documented local access path. Do not list, read, print, or
search for the credential values, and do not use a broader Doppler config. If the scoped command is
unavailable, report the limitation and stop HTTP preview QA.

T3 Code's browser tools cannot currently consume Access headers or cookies. If the shared browser
redirects to Cloudflare sign-in, stop browser QA and report the limitation. Do not copy service-token
values into browser controls, page fields, logs, repository files, Playwright storage state, or a
proxy. Browser authentication must be implemented in the trusted T3 Code browser host.

## Sandboxed GitHub Commands

GitHub authentication checks and operations can report invalid credentials when run inside the
agent sandbox even though the host session is authenticated. If `gh auth status`, `git push`, or
another required GitHub command fails in the sandbox, rerun the actual command with elevated
approval. Do not ask the user to reauthenticate unless the elevated command also reports an
authentication error.
