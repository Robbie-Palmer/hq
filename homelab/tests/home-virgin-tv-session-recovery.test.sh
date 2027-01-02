#!/usr/bin/env bash
set -euo pipefail

homelab_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source_script=${homelab_root}/scripts/recover-home-virgin-tv-session.sh
fixture_root=$(mktemp -d)
fixture_bin=${fixture_root}/bin
capture=${fixture_root}/capture
trap 'rm -rf -- "${fixture_root}"' EXIT

bash -n "${source_script}"
shellcheck "$0" "${source_script}"

mkdir -p "${fixture_bin}"
cat >"${fixture_bin}/doppler" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ ${1:-} == run ]]
shift
[[ ${VIRGIN_TV_USERNAME+x} != x ]]
[[ ${VIRGIN_TV_PASSWORD+x} != x ]]
[[ ${VIRGIN_TV_TOTP+x} != x ]]
expected=(
  --project "${EXPECTED_DOPPLER_PROJECT:-virgin-tv}"
  --config "${EXPECTED_DOPPLER_CONFIG:-prd}"
  --no-fallback
  --only-secrets VIRGIN_TV_USERNAME
  --only-secrets VIRGIN_TV_PASSWORD
  --
)
for expected_argument in "${expected[@]}"; do
  [[ ${1:-} == "${expected_argument}" ]]
  shift
done
export VIRGIN_TV_USERNAME=viewer@example.com
export VIRGIN_TV_PASSWORD='correct horse'
exec "$@"
EOF
cat >"${fixture_bin}/uv" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ ${VIRGIN_TV_USERNAME} == viewer@example.com ]]
[[ ${VIRGIN_TV_PASSWORD} == 'correct horse' ]]
printf '%s\n' "$*" >"${CAPTURE}"
EOF
chmod +x "${fixture_bin}/doppler" "${fixture_bin}/uv"

PATH="${fixture_bin}:/usr/bin:/bin" \
VIRGIN_TV_USERNAME=untrusted-ambient-user \
VIRGIN_TV_PASSWORD=untrusted-ambient-password \
VIRGIN_TV_TOTP=123456 \
CAPTURE="${capture}" \
  "${source_script}"

grep -Fq -- "--no-build --script ${homelab_root}/scripts/recover_virgin_tv_session.py recover" \
  "${capture}"

PATH="${fixture_bin}:/usr/bin:/bin" \
VIRGIN_TV_DOPPLER_PROJECT=test-homelab \
VIRGIN_TV_DOPPLER_CONFIG=test-virgin-tv \
EXPECTED_DOPPLER_PROJECT=test-homelab \
EXPECTED_DOPPLER_CONFIG=test-virgin-tv \
VIRGIN_TV_USERNAME=untrusted-ambient-user \
VIRGIN_TV_PASSWORD=untrusted-ambient-password \
VIRGIN_TV_TOTP=123456 \
CAPTURE="${capture}" \
  "${source_script}"

grep -Fq -- "--no-build --script ${homelab_root}/scripts/recover_virgin_tv_session.py recover" \
  "${capture}"

if PATH="${fixture_bin}:/usr/bin:/bin" \
  VIRGIN_TV_USERNAME='' \
  VIRGIN_TV_PASSWORD='password' \
  "${source_script}" --resolved >/dev/null 2>&1; then
  echo "Expected missing Doppler credentials to be rejected" >&2
  exit 1
fi
