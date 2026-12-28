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

FAKE_MISE_ARGS="${fixture}/managed.args" \
PATH="${fixture}:${PATH}" \
DOPPLER_PIPELINE_ENV_WRAPPED=1 \
CLOUDFLARE_R2_CREDENTIALS='{"managed":true}' \
  bash "${script_dir}/doppler-pipeline-env.sh" dvc status

grep -Fq '//packages/object-storage:r2:managed -- --scope AWS,CLOUDFLARE_R2_CREDENTIALS,dvc' \
  "${fixture}/managed.args"
grep -Fq -- '-- dvc status' "${fixture}/managed.args"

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
