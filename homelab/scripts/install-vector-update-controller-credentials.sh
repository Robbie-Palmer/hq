#!/usr/bin/env bash
set -euo pipefail

target=${VECTOR_UPDATE_CONTROLLER_TARGET:-pi@raspberrypi.tailaa0e46.ts.net}
project=${VECTOR_DEVELOPMENT_DOPPLER_PROJECT:-homelab}
config=${VECTOR_DEVELOPMENT_DOPPLER_CONFIG:-prd_remote_development_host}
token_prefix=raspberry-pi-vector-update-controller
token_name=${token_prefix}-$(date -u +%Y%m%dT%H%M%SZ)
credential_path=/etc/vector-update-controller/doppler-token
lock_path=/var/lib/vector-update-controller/reconcile.lock
token_file=$(mktemp "${TMPDIR:-/tmp}/vector-update-controller-token.XXXXXX")
created_slug=
installed=0

cleanup() {
  rm -f "${token_file}"
  if [[ ${installed} == 0 && -n ${created_slug} ]]; then
    doppler configs tokens revoke "${created_slug}" \
      --project "${project}" \
      --config "${config}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT HUP INT TERM
chmod 600 "${token_file}"

for command in doppler jq ssh; do
  if ! command -v "${command}" >/dev/null 2>&1; then
    echo "${command} is required" >&2
    exit 1
  fi
done

ssh -o BatchMode=yes "${target}" \
  'test "$(hostname)" = raspberrypi && sudo -n test -x /usr/local/lib/vector-update-controller/reconcile-vector-development-update'

doppler configs tokens create "${token_name}" \
  --access read \
  --project "${project}" \
  --config "${config}" \
  --plain >"${token_file}"
if [[ ! -s ${token_file} ]]; then
  echo "Doppler returned an empty Vector controller service token" >&2
  exit 1
fi

created_slug=$(
  doppler configs tokens \
    --project "${project}" \
    --config "${config}" \
    --json \
    | jq -er --arg name "${token_name}" '
        [.[] | select(.name == $name and .access == "read")]
        | if length == 1 then .[0].slug else error("expected one created token") end
      '
)

ssh -o BatchMode=yes "${target}" \
  "sudo -n flock '${lock_path}' install -o root -g root -m 0600 /dev/stdin '${credential_path}'" \
  <"${token_file}"
installed=1

while IFS= read -r old_slug; do
  [[ -n ${old_slug} ]] || continue
  doppler configs tokens revoke "${old_slug}" \
    --project "${project}" \
    --config "${config}" >/dev/null
done < <(
  doppler configs tokens \
    --project "${project}" \
    --config "${config}" \
    --json \
    | jq -r \
      --arg prefix "${token_prefix}-" \
      --arg current "${created_slug}" \
      '.[] | select(.name | startswith($prefix)) | select(.slug != $current) | .slug'
)

ssh -o BatchMode=yes "${target}" \
  'sudo -n systemctl start vector-update-controller.service'
echo "Installed the scoped Vector update credential and started one reconciliation"
