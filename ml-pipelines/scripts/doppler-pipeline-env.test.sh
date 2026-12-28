#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf -- "${fixture}"' EXIT

cat >"${fixture}/mise" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "--cd" ]]; then
  printf '%s\n' "$*" >"${FAKE_DVC_MISE_ARGS}"
  printf '%s\n' "${FAKE_UV_PATH}"
  exit 0
fi
[[ "${CLOUDFLARE_R2_CREDENTIALS}" == '{"managed":true}' ]]
printf '%s\n' "$*" >"${FAKE_MISE_ARGS}"
SH
chmod +x "${fixture}/mise"

cat >"${fixture}/doppler" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >"${FAKE_DOPPLER_ARGS}"
SH
chmod +x "${fixture}/doppler"

cat >"${fixture}/uv" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >"${FAKE_UV_ARGS}"
pwd >"${FAKE_UV_CWD}"
SH
chmod +x "${fixture}/uv"

env \
  -u DOPPLER_ML_PIPELINES_PROJECT \
  -u DOPPLER_ML_PIPELINES_CONFIG \
  -u DOPPLER_PIPELINE_ENV_WRAPPED \
  -u AWS_ACCESS_KEY_ID \
  -u AWS_SECRET_ACCESS_KEY \
  -u R2_ACCESS_KEY_ID \
  -u R2_SECRET_ACCESS_KEY \
  FAKE_DOPPLER_ARGS="${fixture}/doppler.args" \
  PATH="${fixture}:${PATH}" \
  DOPPLER_PROJECT=homelab \
  bash "${script_dir}/doppler-pipeline-env.sh" dvc status

grep -Fq 'run --project personal-site --config dev_ml_pipelines -- bash' \
  "${fixture}/doppler.args"
grep -Fq -- 'dvc status' "${fixture}/doppler.args"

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

mkdir "${fixture}/pipeline"
(
  cd "${fixture}/pipeline"
  FAKE_DVC_MISE_ARGS="${fixture}/dvc-mise.args" \
  FAKE_UV_ARGS="${fixture}/uv.args" \
  FAKE_UV_CWD="${fixture}/uv.cwd" \
  FAKE_UV_PATH="${fixture}/uv" \
  PATH="${fixture}:${PATH}" \
    bash "${script_dir}/dvc.sh" status --cloud
)

grep -Fq -- "--cd ${script_dir}/.. which uv" "${fixture}/dvc-mise.args"
grep -Fq -- "run --project ${script_dir}/../dvc-tool --frozen -- dvc status --cloud" \
  "${fixture}/uv.args"
grep -Fxq -- "${fixture}/pipeline" "${fixture}/uv.cwd"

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
