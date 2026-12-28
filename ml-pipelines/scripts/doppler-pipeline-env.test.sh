#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf -- "${fixture}"' EXIT

cat >"${fixture}/mise" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "${CLOUDFLARE_R2_CREDENTIALS}" == '{"managed":true}' ]]
printf '%s\n' "$*" >"${FAKE_MISE_ARGS}"
SH
chmod +x "${fixture}/mise"

env \
  -u GH_TOKEN \
  -u GITHUB_REPOSITORY \
  -u GITHUB_RUN_ID \
  -u GITHUB_RUN_NUMBER \
  -u GITHUB_SERVER_URL \
  FAKE_MISE_ARGS="${fixture}/managed.args" \
  PATH="${fixture}:${PATH}" \
  DOPPLER_PIPELINE_ENV_WRAPPED=1 \
  CLOUDFLARE_R2_CREDENTIALS='{"managed":true}' \
  OPENROUTER_API_KEY=openrouter-secret \
  bash "${script_dir}/doppler-pipeline-env.sh" dvc status

grep -Fq '//packages/object-storage:r2:managed -- --scope AWS,CLOUDFLARE_R2_CREDENTIALS,dvc' \
  "${fixture}/managed.args"
grep -Fq -- '--pass-env OPENROUTER_API_KEY' "${fixture}/managed.args"
if grep -Fq -- '--pass-env GITHUB_' "${fixture}/managed.args"; then
  echo "Local managed commands must not require GitHub Actions metadata." >&2
  exit 1
fi
if grep -Fq -- '--pass-env GH_TOKEN' "${fixture}/managed.args"; then
  echo "Local managed commands must not require a GitHub token." >&2
  exit 1
fi
grep -Fq -- '-- dvc status' "${fixture}/managed.args"

env \
  -u OPENROUTER_API_KEY \
  FAKE_MISE_ARGS="${fixture}/managed-ci.args" \
  PATH="${fixture}:${PATH}" \
  DOPPLER_PIPELINE_ENV_WRAPPED=1 \
  CLOUDFLARE_R2_CREDENTIALS='{"managed":true}' \
  GH_TOKEN=github-token \
  GITHUB_REPOSITORY=Robbie-Palmer/hq \
  GITHUB_RUN_ID=123 \
  GITHUB_RUN_NUMBER=456 \
  GITHUB_SERVER_URL=https://github.com \
  bash "${script_dir}/doppler-pipeline-env.sh" dvc push

for name in \
  GH_TOKEN \
  GITHUB_REPOSITORY \
  GITHUB_RUN_ID \
  GITHUB_RUN_NUMBER \
  GITHUB_SERVER_URL; do
  grep -Fq -- "--pass-env ${name}" "${fixture}/managed-ci.args"
done
if grep -Fq -- '--pass-env OPENROUTER_API_KEY' "${fixture}/managed-ci.args"; then
  echo "Unset pipeline secrets must not be declared for pass-through." >&2
  exit 1
fi
grep -Fq -- '-- dvc push' "${fixture}/managed-ci.args"

cat >"${fixture}/consumer" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "${AWS_ACCESS_KEY_ID}" == legacy-access ]]
[[ "${AWS_SECRET_ACCESS_KEY}" == legacy-secret ]]
SH
chmod +x "${fixture}/consumer"

DOPPLER_PIPELINE_ENV_WRAPPED=1 \
R2_ACCESS_KEY_ID=legacy-access \
R2_SECRET_ACCESS_KEY=legacy-secret \
  bash "${script_dir}/doppler-pipeline-env.sh" "${fixture}/consumer"

echo "doppler pipeline R2 credential wrapper tests passed"
