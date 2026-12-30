#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf -- "${fixture}"' EXIT
fake_bin="${fixture}/bin"
captures="${fixture}/captures"
mkdir -p "${fake_bin}" "${captures}"

cat >"${fake_bin}/doppler" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case "${3:-}" in
  CLOUDFLARE_R2_CREDENTIALS)
    printf '%s\n' '{"schemaVersion":1,"accountId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","accessKeyId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","secretAccessKey":"managed-secret"}'
    ;;
  RESTIC_PASSWORD)
    printf '%s\n' 'restic-password'
    ;;
  R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|CLOUDFLARE_ACCOUNT_ID)
    echo "legacy R2 secret was read" >&2
    exit 90
    ;;
  *)
    exit 91
    ;;
esac
SH

cat >"${fake_bin}/ssh-keygen" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == -F ]]; then
  printf '%s\n' 'remote-development ssh-ed25519 fixture-key'
else
  cat >/dev/null
  printf '%s\n' '256 SHA256:fixture remote-development (ED25519)'
fi
SH

cat >"${fake_bin}/ssh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
counter_file="${FAKE_SSH_CAPTURE_DIR}/counter"
counter=0
[[ ! -f "${counter_file}" ]] || counter=$(<"${counter_file}")
counter=$((counter + 1))
printf '%s\n' "${counter}" >"${counter_file}"
cat >"${FAKE_SSH_CAPTURE_DIR}/${counter}"
SH
chmod +x "${fake_bin}/doppler" "${fake_bin}/ssh-keygen" "${fake_bin}/ssh"

PATH="${fake_bin}:${PATH}" \
HOME="${fixture}/home" \
FAKE_SSH_CAPTURE_DIR="${captures}" \
REMOTE_DEVELOPMENT_HOST_KEY_SHA256='SHA256:fixture' \
REMOTE_DEVELOPMENT_KNOWN_HOSTS_FILE="${fixture}/known_hosts" \
  bash "${script_dir}/install-remote-development-backup-credentials.sh"

grep -Fq 'AWS_ACCESS_KEY_ID=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' "${captures}/1"
grep -Fq 'AWS_SECRET_ACCESS_KEY=managed-secret' "${captures}/1"
grep -Fq 'RESTIC_REPOSITORY=s3:https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com/remote-development-workspace-backups/restic/operator' "${captures}/1"
grep -Fxq 'restic-password' "${captures}/2"

echo "remote-development managed backup credential install test passed"
