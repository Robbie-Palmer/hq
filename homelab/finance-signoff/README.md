# Personal Finance sign-off

When Vector is busy, put `<!-- finance-ci: hosted -->` on its own line in
the PR description before opening the draft or pushing the next commit.
Skip both sign-off commands. The verifier reads the triggering event and
immediately selects hosted checks even if a matching App result exists.
The marker applies to subsequent pushes until removed. Editing the body
alone does not change a run already in progress.

Otherwise, for a same-repository draft against current main, push first and run
`mise //:finance:signoff:submit -- NUMBER` from the PR checkout. This requests
a clean run or reuses a verified success. Check the result with
`mise //:finance:signoff:verify -- NUMBER`. The latter also checks the enabled
repository App ID and local HEAD. Both commands need Tailnet access. The
operator needs jq and SSH access to the Pi and Vector. No GitHub credentials
enter the container.

Only the application paths in [policy.mjs](policy.mjs) qualify. The supported
diff contains up to 100 regular files. Rebase or merge current main first.
Forks, mixed PRs, scripts, manifest changes, mode changes, unavailable hosts
and stale receipts use hosted CI. The workflow reads the policy from the PR
base. It allows four minutes for evidence on eligible changes. Only the
expected App's successful check for this PR, head, base and policy skips
the duplicate finance unit, type, market and model checks. The affected
projects workflow selects the shared site and finance browser jobs in
parallel with verification. Neither waits for the App. GitHub still checks
UI conventions and runs the finance export in Chromium. SonarQube and
CodeQL continue independently.
The submitter sends the checked revisions to Vector. If either ref moves
before fetch or publication, submit again against the updated checkout.

Full sign-off runs the database checks alongside the UI and domain checks.
When `TEST_DATABASE_URL` is set, the data package must finish before the API
integration suite starts because both clean the same tables. With separate
disposable databases the suites can run concurrently.

The finance UI unit suite uses eight workers for full sign-off on hosts with
at least 16 CPUs and a budget of five or more parallel mise jobs. Quick
sign-off and smaller hosts keep four workers. Set `FINANCE_SIGNOFF_JOBS` to
lower the job budget if the machine is under load.

The standalone app uses policy `finance-full-v2`. Rebuild the image for
the new workspace and update the policy on both hosts before activation.
The verifier rejects receipts from the previous layout.

## Provision the hosts

Use an administrator-reviewed copy outside the PR workspace. Treat both
administrators as trusted. Restrict SSH to trusted operators and keep access
to root, sudo and Docker away from untrusted code. The installed programs
live in root-only `/opt/finance-signoff`. No permanent listener is needed.

On Vector use the homelab flake, Docker and the enforced K3s container
AppArmor profile. Run these commands from a trusted repository root on main.
The dependency build needs registry access. Only trusted manifests and
patches enter that step. The smoke test runs offline with the same CPU,
memory and process limits as a submission. The root filesystem is read-only.
A single 10 GiB tmpfs under `/tmp` contains the dependency copy, working
tree, caches and database. This memory counts towards the 24 GiB limit.
The host caps log size separately. The installer needs root to create
`/opt/finance-signoff` and protect the private key.

```bash
base=$(git rev-parse HEAD)
image=$(nix build --no-link --print-out-paths ./homelab#finance-signoff-image)
tools=$(docker load -i "$image" | sed -n 's/^Loaded image: //p')
digest=$(bash homelab/finance-signoff/dependencies.sh "$PWD" "$base" "$tools")
bash homelab/finance-signoff/run.sh "$PWD" "$base" "$digest"
node_path=$(nix build --no-link --print-out-paths ./homelab#finance-signoff-node)
sudo bash homelab/finance-signoff/install-vector.sh "$PWD" "$base" "$digest" "$node_path" > public-pins
```

Transfer only `public-pins` to the Pi over authenticated SSH. Check the
digest on both machines. On the Pi use Node 20 or newer, OpenSSL and an
operator-reviewed copy of this directory. Run
`sudo bash install-pi.sh < public-pins`. Rebuild and reinstall when the
dependency inputs or runner change. Increment the policy version when
invalidating previous evidence and deploy both sides together. A change to
the task or gate goes through hosted review.

## Register and activate

Register `robbie-palmer-hq-signoff` once for the monorepo. The Pi holds
the shared App key. Each project needs its own check name, signed policy
and file scope. Personal Finance is the first consumer and accepts only
`local-signoff/personal-finance`. Reuse the installation for future projects
and enable each workflow only after testing its own policy.

1. Run `mise //:signoff:register` on the operator Mac. Open the
   single-use local address within one hour. The SSH tunnel carries the
   manifest callback to the Pi, which exchanges it for the private key.
   Confirm creation as Robbie-Palmer. Install only on `Robbie-Palmer/hq`.
   The private App uses Checks write and Contents and Pull requests read.
   Webhooks are disabled. No PEM belongs in a PR, the checkout or chat.
2. Once the policy is on main, submit an eligible draft with hosted checks
   still enabled. Compare the App ID in GitHub with `app.id` on the Pi,
   inspect the completed check and confirm a fresh push invalidates it.
3. Set the repository Actions variable `HQ_SIGNOFF_APP_ID` to that
   numeric ID. Verify the new head. Confirm the next eligible PR skips
   duplicate jobs and a mixed PR still runs them. The review loop consumes
   this result. A repository-wide required check would block unrelated PRs.

## Recovery

Remove `HQ_SIGNOFF_APP_ID` and rerun hosted CI to disable all local sign-offs.
If the App key is compromised, revoke it in GitHub and replace the Pi's
`app.pem` with a fresh key owned by root with mode 0600. For a compromised
Vector, rotate the Ed25519 key pair and reinstall the public pin on the Pi.
Invalidate prior approvals by changing the policy version before reactivation.

Vector keeps the most recent log at `/opt/finance-signoff/last-run.log`.
Compare its SHA-256 with the check output. Treat log content as untrusted.
Only one run owns the lock at a time. Retry after a busy run or use hosted
CI. The runner stops after 20 minutes. Missing evidence never authorizes
a skip. Investigate failed checks even if hosted fallback later succeeds.
